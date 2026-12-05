import "server-only";
import mysql from "mysql2/promise";
import type { Pool as MysqlPool, RowDataPacket } from "mysql2/promise";
import type { PoolConnection as CoreConnection, ExecuteValues } from "mysql2";
import { Pool as PgPool, types } from "pg";
import type { CustomTypesConfig } from "pg";

type Db = "HIS" | "INSIGHT";

// Cached on globalThis so dev HMR reuses pools instead of opening new ones on every reload.
const cache = globalThis as typeof globalThis & { __hisPool?: MysqlPool; __insightPool?: PgPool; __insightJobs?: Set<string> };

function config(db: Db) {
  const keys = ["HOST", "PORT", "USER", "PASSWORD", "DATABASE"].map((k) => `${db}_${k}`);
  const missing = keys.filter((k) => !process.env[k]);
  // Names only, never values.
  if (missing.length) throw new Error(`Missing env: ${missing.join(", ")}`);
  const [host, port, user, password, database] = keys.map((k) => process.env[k]!);
  return { host, port: Number(port), user, password, database };
}

/** HIS = HOSxP on MySQL (production, read-only). */
function hisPool(): MysqlPool {
  if (cache.__hisPool) return cache.__hisPool;
  const p = mysql.createPool({
    ...config("HIS"),
    charset: "UTF8MB4_UNICODE_CI",
    timezone: "+07:00",
    dateStrings: true, // DATE/DATETIME come back as Thai-local strings, no UTC shift
    multipleStatements: false,
    connectionLimit: 3, // keep the production HIS lightly loaded
    maxIdle: 1,
    idleTimeout: 60_000,
    queueLimit: 50,
    connectTimeout: 10_000,
    enableKeepAlive: true,
  });
  // Runs before any query on a new connection; a connection that cannot be made read-only is destroyed.
  // The event hands over the core (callback) connection despite the promise typings.
  p.on("connection", (c) => {
    const conn = c as unknown as CoreConnection;
    // The server's init_connect forces SET NAMES tis620, so UTF-8 params would be misread (Thai search finds nothing).
    conn.query("SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci", (err) => err && conn.destroy());
    conn.query("SET SESSION TRANSACTION READ ONLY", (err) => err && conn.destroy());
  });
  return (cache.__hisPool = p);
}

// DATE/TIMESTAMP/TIMESTAMPTZ come back as the server's text (Thai time via the session timezone),
// matching his. Scoped to the insight pool, so pg's global type parsers stay untouched.
const DATE_TYPES = new Set<number>([types.builtins.DATE, types.builtins.TIMESTAMP, types.builtins.TIMESTAMPTZ]);
const insightTypes: CustomTypesConfig = {
  getTypeParser: (id, format) => (DATE_TYPES.has(id) ? (v: string) => v : types.getTypeParser(id, format)),
};

/** INSIGHT = this app's own PostgreSQL. */
function insightPool(): PgPool {
  if (cache.__insightPool) return cache.__insightPool;
  const p = new PgPool({
    ...config("INSIGHT"),
    options: "-c timezone=Asia/Bangkok",
    types: insightTypes,
    max: 10,
    idleTimeoutMillis: 60_000,
    connectionTimeoutMillis: 10_000,
    keepAlive: true,
  });
  // pg-pool re-emits errors of idle and destroyed clients here; unhandled they are uncaught exceptions.
  // Code only: the message can hold the host, port, user or database name.
  p.on("error", (e: Error & { code?: unknown }) =>
    console.error("insight pool", typeof e.code === "string" && /^[A-Z0-9_]{1,40}$/.test(e.code) ? e.code : "connection error"));
  return (cache.__insightPool = p);
}

// ponytail: this guard is only a backstop. The real protection is the HIS DB user having SELECT-only
// grants. Leading comments are rejected outright (they can hide the verb, incl. /*! executable */ ones),
// and any ';' except a trailing one is rejected, so a literal ';' inside a string must go in params.
// Note: a session READ ONLY transaction still allows TEMPORARY tables; the guard blocks CREATE.
const READ_ONLY = /^(SELECT|WITH|SHOW|DESCRIBE|DESC|EXPLAIN)\b/i;

export function assertReadOnlySql(sql: string): void {
  const s = sql.trim().replace(/;\s*$/, "");
  if (!READ_ONLY.test(s) || s.includes(";")) {
    throw new Error("HIS is read-only: only a single SELECT/WITH/SHOW/DESCRIBE/EXPLAIN statement is allowed");
  }
}

/**
 * Escape % _ \ so user text matches literally. Works for both DBs: `\` is the default LIKE escape in
 * MySQL and PostgreSQL. his: `LIKE ?`, insight: `LIKE $1`, with `%${escapeLike(q)}%` as the param.
 */
export const escapeLike = (s: string) => s.replace(/[\\%_]/g, "\\$&");

/** Read from the hospital HIS (production, read-only). Placeholders are `?`. There is intentionally no write API for HIS. */
export async function hisQuery<T = RowDataPacket>(sql: string, params: ExecuteValues[] = []): Promise<T[]> {
  assertReadOnlySql(sql);
  const [rows] = await hisPool().query<RowDataPacket[]>(sql, params);
  return rows as T[];
}

/** Read from the app's own database. Placeholders are `$1, $2, …` (PostgreSQL), not `?`. */
export async function insightQuery<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const { rows } = await insightPool().query(sql, params);
  return rows as T[];
}

/**
 * INSERT/UPDATE/DELETE on the app's own database. Placeholders are `$1, $2, …`.
 * Need generated values back? Use `insightQuery` with `RETURNING`.
 */
export async function insightExecute(sql: string, params: unknown[] = []): Promise<{ rowCount: number }> {
  const { rowCount } = await insightPool().query(sql, params);
  return { rowCount: rowCount ?? 0 };
}

export type InsightTx = <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;

/**
 * Runs `fn` in one insight transaction: COMMIT when it resolves, ROLLBACK when it throws (and rethrows).
 * `tx(sql, params)` works like `insightQuery` (returns rows) but on the transaction's own connection.
 */
export async function insightTransaction<T>(fn: (tx: InsightTx) => Promise<T>): Promise<T> {
  const client = await insightPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(async (sql, params = []) => (await client.query(sql, params)).rows);
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Another job holds the lock of `insightExclusive`. This job never started. */
export class InsightBusyError extends Error {}

/** `insightExclusive` gave up its connection. `commitUnknown`: a COMMIT was sent and its answer never came, so it may have been saved. */
export class InsightJobError extends Error {
  reason: "lost" | "timeout" | "finished";
  commitUnknown: boolean;
  constructor(reason: InsightJobError["reason"], commitUnknown: boolean, cause?: unknown) {
    super(`insight job stopped: ${reason}${commitUnknown ? ", commit result unknown" : ""}`, { cause });
    this.reason = reason;
    this.commitUnknown = commitUnknown;
  }
}

/** `query` and `transaction` work like `insightQuery` and `insightTransaction`, but on the one connection that holds the lock. */
export type InsightSession = { query: InsightTx; transaction: typeof insightTransaction };

const JOB_CONTROL_MS = 10_000; // lock and unlock statements answer at once unless the connection is dead

/**
 * Runs `fn` as the only job on `key` (PostgreSQL session lock, never waits: taken = InsightBusyError). The lock lives on one
 * dedicated connection, so `fn` must write through `db` only: once that connection is lost, or destroyed after `ms`, every
 * later `db` call throws InsightJobError before reaching PostgreSQL. `fn` itself cannot be cancelled (a hung HIS read keeps going).
 * Calling it again with the same key inside `fn` is InsightBusyError.
 */
export async function insightExclusive<T>(key: string, ms: number, fn: (db: InsightSession) => Promise<T>): Promise<T> {
  // Checked before checkout so a burst of rejected requests uses no pool connection; the PostgreSQL lock covers other processes.
  const jobs = (cache.__insightJobs ??= new Set());
  if (jobs.has(key)) throw new InsightBusyError(key);
  jobs.add(key);
  try {
    const client = await insightPool().connect();
    const state: { dead?: InsightJobError; committing: boolean } = { committing: false };
    let stop!: (e: InsightJobError) => void;
    const stopped = new Promise<never>((_, reject) => (stop = reject));
    // The error listener stays on a destroyed client: its socket can still report errors.
    const kill = (reason: "lost" | "timeout", cause?: unknown) => {
      if (state.dead) return;
      state.dead = new InsightJobError(reason, state.committing, cause);
      client.release(true);
      stop(state.dead);
    };
    const onError = (e: Error) => kill("lost", e);
    client.on("error", onError);

    const query: InsightTx = async <R>(sql: string, params: unknown[] = []) => {
      if (state.dead) throw state.dead;
      try {
        return (await client.query(sql, params)).rows as R[];
      } catch (e) {
        // FATAL (e.g. terminated by the server) arrives as a query error before the connection closes.
        if ((e as { severity?: string }).severity === "FATAL") kill("lost", e);
        throw state.dead ?? e;
      }
    };
    const transaction: InsightSession["transaction"] = async (run) => {
      await query("BEGIN");
      try {
        const result = await run(query);
        state.committing = true;
        await query("COMMIT");
        state.committing = false;
        return result;
      } catch (e) {
        if (state.committing) kill("lost", e); // never reuse a connection whose COMMIT failed
        else await query("ROLLBACK").catch((re) => kill("lost", re));
        throw state.dead ?? e;
      }
    };

    let timer = setTimeout(() => kill("lost"), JOB_CONTROL_MS);
    try {
      const [{ ok }] = await Promise.race([query<{ ok: boolean }>("SELECT pg_try_advisory_lock(hashtext($1)) AS ok", [key]), stopped]);
      if (!ok) throw new InsightBusyError(key);
      clearTimeout(timer);
      timer = setTimeout(() => kill("timeout"), ms);
      try {
        // Promise.race also handles the loser's later rejection, e.g. the job failing after its timeout.
        return await Promise.race([fn({ query, transaction }), stopped]);
      } finally {
        clearTimeout(timer);
        timer = setTimeout(() => kill("lost"), JOB_CONTROL_MS);
        const unlocked = await Promise.race([query<{ ok: boolean }>("SELECT pg_advisory_unlock(hashtext($1)) AS ok", [key]), stopped]).catch(() => []);
        if (!unlocked[0]?.ok) kill("lost"); // closing the connection frees the lock
      }
    } finally {
      clearTimeout(timer);
      if (!state.dead) {
        state.dead = new InsightJobError("finished", false); // leftover work must not use the pooled connection
        client.off("error", onError);
        client.release();
      }
    }
  } finally {
    jobs.delete(key);
  }
}
