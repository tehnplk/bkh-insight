-- ทะเบียนรายที่ระบบพักไว้ (การเงินตอบคำถามข้อ 2): รายที่ระบบไม่ตัดหรือไม่ปิดเองต้องมีคนตามจนจบ
-- ผู้รับผิดชอบ = งานประกัน ผู้สำรอง = การเงิน ตรวจทุกสัปดาห์ ; รายชื่อมีข้อมูลผู้ป่วย จึงเปิดได้เฉพาะ admin และกลุ่ม insurance/finance

-- กลุ่มผู้ใช้: หนึ่งคนมีได้หลายกลุ่ม แยกจาก role (user/admin) ; อ่านตอน sign-in เหมือน role (src/auth.ts)
ALTER TABLE users ADD COLUMN teams text[] NOT NULL DEFAULT '{}';
ALTER TABLE users ADD CONSTRAINT users_teams_check CHECK (teams <@ ARRAY['insurance', 'finance']::text[]);

-- หนึ่งแถวต่อ (หนี้, เหตุ, เอกสาร) ; ref = ref ของหนี้หลัก (OP เลขที่ลูกหนี้ / IP AN) ; doc NULL = งานดึงยอด
-- ระบบพักซ้ำ = last_seen_at ใหม่ ถ้าปิดเรื่องแล้วเปิดใหม่ ; updated_at เปลี่ยนเมื่อคนบันทึกหรือระบบเปิดใหม่ ใช้กันสองคนบันทึกทับกัน
CREATE TABLE ar_case (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  patient_type text NOT NULL CHECK (patient_type IN ('OP', 'IP')),
  ref text NOT NULL,
  vn varchar(13),
  an varchar(12),
  reason text NOT NULL,
  source text NOT NULL CHECK (source IN ('sync', 'settle')),
  doc text,
  amount numeric(14, 2),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'checking', 'closed')),
  owner_name text,
  reviewed_at timestamptz,
  reviewed_by text,
  decision text,
  closed_at timestamptz,
  closed_by text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ar_case_closed_check CHECK ((status = 'closed') = (closed_at IS NOT NULL) AND (status <> 'closed' OR COALESCE(decision, '') <> ''))
);
CREATE UNIQUE INDEX ar_case_key ON ar_case (patient_type, ref, reason, (COALESCE(doc, '')));
CREATE INDEX ar_case_vn ON ar_case (vn);
CREATE INDEX ar_case_an ON ar_case (an);

-- ประวัติต่อท้ายอย่างเดียว (ระบบพบ/พักซ้ำ และทุกการบันทึกของคน)
CREATE TABLE ar_case_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  case_id bigint NOT NULL REFERENCES ar_case (id),
  at timestamptz NOT NULL DEFAULT now(),
  by_name text NOT NULL,
  action text NOT NULL CHECK (action IN ('found', 'reopen', 'review', 'close')),
  status text NOT NULL CHECK (status IN ('open', 'checking', 'closed')),
  note text
);
CREATE INDEX ar_case_log_case ON ar_case_log (case_id, id);

CREATE FUNCTION ar_case_log_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ar_case_log: ประวัติต่อท้ายอย่างเดียว ห้ามแก้หรือลบ';
END $$;
CREATE TRIGGER ar_case_log_append_only BEFORE UPDATE OR DELETE ON ar_case_log
  FOR EACH ROW EXECUTE FUNCTION ar_case_log_append_only();
CREATE TRIGGER ar_case_log_no_truncate BEFORE TRUNCATE ON ar_case_log
  FOR EACH STATEMENT EXECUTE FUNCTION ar_case_log_append_only();
