// ใช้ในเทสต์เท่านั้น: แทน module "pg" ด้วย pg-pool ตัวจริง + client จำลองที่พฤติกรรมตรงกับ pg 8.23 (คิวคำสั่งต่อ client, error event, end ตัดคำสั่งที่ค้าง)
// และ PostgreSQL จำลองเฉพาะ transaction กับ advisory lock ; ไม่ใช่หลักฐานแทนฐานจริง
import { EventEmitter } from "node:events";
import PgPool from "pg-pool";

export const types = { builtins: { DATE: 1082, TIMESTAMP: 1114, TIMESTAMPTZ: 1184 }, getTypeParser: () => (v) => v };

/** ตั้งใหม่ด้วย reset() : run(sql, params, client) ตอบคำสั่งอื่น, onQuery(sql, client) แทรกก่อนทุกคำสั่ง, onRollback()/onLock(key) ตาม transaction */
export const server = {};
let nextId = 1;
export function reset(o = {}) {
  for (const k of Object.keys(server)) delete server[k];
  Object.assign(server, { locks: new Map(), log: [], clients: [], connects: 0, run: async () => [], onQuery: null, onLock: null, onRollback: null, unlock: null, ...o });
}
reset();

const XACT = /pg_advisory_xact_lock\(hashtext\('(\w+)'\)\)/;
async function execute(c, sql, params) {
  server.log.push({ id: c.id, sql, params });
  await server.onQuery?.(sql, c);
  if (c.gone) return []; // server เห็นว่า client ปิดแล้ว
  if (sql === "BEGIN") c.tx = new Set();
  else if (sql === "COMMIT") free(c, false);
  else if (sql === "ROLLBACK") free(c, true);
  else if (sql.includes("pg_try_advisory_lock")) {
    const ok = !server.locks.has(params[0]);
    if (ok) server.locks.set(params[0], c);
    return [{ ok }];
  } else if (sql.includes("pg_advisory_unlock")) {
    if (server.unlock) return server.unlock();
    const ok = server.locks.get(params[0]) === c;
    if (ok) server.locks.delete(params[0]);
    return [{ ok }];
  } else if (XACT.test(sql)) {
    const key = sql.match(XACT)[1];
    while (server.locks.has(key) && server.locks.get(key) !== c) await new Promise((r) => setImmediate(r));
    server.locks.set(key, c);
    (c.tx ??= new Set()).add(key);
    await server.onLock?.(key, c);
    if (c.gone) free(c, true);
  } else return server.run(sql, params, c);
  return [];
}
function free(c, rollback) {
  if (rollback && c.tx?.size) server.onRollback?.(c);
  for (const key of c.tx ?? []) server.locks.delete(key);
  c.tx = null;
}

class FakeClient extends EventEmitter {
  constructor() {
    super();
    Object.assign(this, { id: nextId++, _queryable: true, _ending: false, gone: false, queue: Promise.resolve(), pending: new Set(), tx: null, released: [] });
    server.clients.push(this);
  }
  connect(cb) {
    server.connects++;
    setImmediate(cb, null);
  }
  ref() {}
  unref() {}
  query(sql, params, cb) {
    const p = this.#run(sql, params ?? []).then((rows) => ({ rows, rowCount: rows.length }));
    if (!cb) return p;
    p.then((r) => cb(null, r), cb);
  }
  #run(sql, params) {
    if (!this._queryable) return Promise.reject(new Error("Client has encountered a connection error and is not queryable"));
    if (this._ending) return Promise.reject(new Error("Client was closed and is not queryable"));
    return new Promise((resolve, reject) => {
      this.pending.add(reject);
      const done = (f) => (v) => (this.pending.delete(reject), f(v));
      this.queue = this.queue.then(() => (this.gone ? [] : execute(this, sql, params))).then(done(resolve), done(reject));
    });
  }
  /** server ปิด session: คืน lock ทุกตัวและ ROLLBACK (คำสั่งที่กำลังรอ ar_ledger คืนเมื่อได้ lock แล้วส่งคำตอบไม่ได้) */
  #close(error) {
    this.gone = true;
    for (const reject of this.pending) process.nextTick(reject, error);
    this.pending.clear();
    free(this, true);
    for (const [key, c] of server.locks) if (c === this) server.locks.delete(key);
  }
  /** connection หลุดเอง */
  drop(error = new Error("Connection terminated unexpectedly")) {
    this._queryable = false;
    this.#close(error);
    this.emit("error", error);
  }
  end(cb) {
    this._ending = true;
    this.#close(new Error("Connection terminated"));
    if (cb) setImmediate(cb);
  }
}

// idleTimeoutMillis 0 = ไม่ตั้ง timer ให้ client ว่าง เทสต์จึงจบได้ทันที
export class Pool extends PgPool {
  constructor(o) {
    super({ ...o, idleTimeoutMillis: 0 }, FakeClient);
    server.pool = this;
    this.on("release", (err, client) => client.released.push(err));
  }
}
