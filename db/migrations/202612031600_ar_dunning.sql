-- หนังสือทวงถามหนี้ค้างชำระของผู้ป่วย (/fund/ar-dunning) จากหนี้ในสมุดบัญชี .106/.107 (ค้างชำระ source arrears และเรียกเก็บหน่วยงาน 16/44)
-- ไม่เก็บชื่อ/ที่อยู่ผู้ป่วย (อ่านสดจาก HOSxP ตอนแสดง/พิมพ์) ; ไม่แตะ ar_ledger และไม่ตัดหนี้สูญ

-- ค่าตั้งค่าแถวเดียว (แบบหน้าตั้งค่าของโปรแกรม Claim) แก้เฉพาะ admin
CREATE TABLE ar_dunning_setting (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  doc_prefix text NOT NULL DEFAULT '',        -- "ที่ พล 0333.309/" ส่วนหลัง "/" เว้นว่างให้งานบริหารออกเลข
  org_address text NOT NULL DEFAULT '',       -- ที่อยู่โรงพยาบาลหลายบรรทัด (มุมขวาบนของหนังสือ และผู้ส่งบนซอง)
  postcode text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  fax text NOT NULL DEFAULT '',
  issuer_unit text NOT NULL DEFAULT '',       -- หน่วยงานที่ออก (มุมซ้ายล่าง)
  banks jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(banks) = 'array'),   -- [{ bank, account_no, account_name }]
  signer_name text NOT NULL DEFAULT '',
  signer_position text NOT NULL DEFAULT '',   -- หลายบรรทัดได้
  slogan1 text NOT NULL DEFAULT '',
  slogan2 text NOT NULL DEFAULT '',
  body_intro text NOT NULL DEFAULT 'ตามที่ท่านได้เข้ารับการรักษาพยาบาลที่โรงพยาบาล และยังมีค่ารักษาพยาบาลค้างชำระ ตามรายการดังนี้',
  body_closing text NOT NULL DEFAULT 'จึงเรียนมาเพื่อโปรดชำระค่ารักษาพยาบาลดังกล่าวที่งานการเงินของโรงพยาบาล หรือโอนเข้าบัญชีตามที่ระบุไว้ หากท่านได้ชำระแล้ว ขออภัยมา ณ ที่นี้',
  wait_days int NOT NULL DEFAULT 30 CHECK (wait_days BETWEEN 0 AND 365),        -- เริ่มทวงหลังวันรับบริการ/จำหน่าย (รอส่วนลดของงานประกัน)
  interval_months int NOT NULL DEFAULT 1 CHECK (interval_months BETWEEN 1 AND 12),
  max_rounds int NOT NULL DEFAULT 3 CHECK (max_rounds BETWEEN 1 AND 12),
  envelope text NOT NULL DEFAULT 'DL' CHECK (envelope IN ('DL', 'C5')),
  updated_by text,
  updated_at timestamptz
);
INSERT INTO ar_dunning_setting (id) VALUES (1);

-- รูปของหนังสือ (ตราครุฑ/โลโก้ ลายเซ็น QR) ไม่เกิน 1 MB ชนิด PNG/JPEG (route ตรวจ magic bytes)
CREATE TABLE ar_dunning_image (
  kind text PRIMARY KEY CHECK (kind IN ('logo', 'signature', 'qr_pay', 'qr_line')),
  mime text NOT NULL CHECK (mime IN ('image/png', 'image/jpeg')),
  data bytea NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 1048576),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- หนังสือหนึ่งฉบับต่อ HN ต่อครั้งที่ออก ; round_no = ครั้งที่บนหัวหนังสือ (สูงสุดของรายการ)
CREATE TABLE ar_dunning_letter (
  id bigserial PRIMARY KEY,
  hn text NOT NULL,
  round_no int NOT NULL CHECK (round_no >= 1),
  issued_on date NOT NULL,
  total numeric(14,2) NOT NULL CHECK (total > 0),
  issued_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ar_dunning_letter_hn_idx ON ar_dunning_letter (hn, id DESC);

-- รายการหนี้ในหนังสือ: ส่งครั้งที่เท่าไรต่อหนี้ (patient_type, ref) และยอด ณ วันออก ; หนี้หนึ่งนับครั้งที่ n ได้ครั้งเดียว
--   counted = false: หนี้ที่ส่งครบจำนวนครั้งแล้วแต่ยังค้าง แสดงในฉบับใหม่ของ HN โดยไม่นับครั้งเพิ่ม (round_no = ครั้งล่าสุด)
CREATE TABLE ar_dunning_item (
  letter_id bigint NOT NULL REFERENCES ar_dunning_letter,
  patient_type text NOT NULL CHECK (patient_type IN ('OP', 'IP')),
  ref text NOT NULL,
  vn varchar(13),
  an varchar(12),
  ref_date date NOT NULL,       -- วันรับบริการ (OP) / วันจำหน่าย (IP) ของหนี้
  service_date date,            -- วันรับบริการ (OP) / วัน admit (IP) จาก HOSxP ตอนออก
  round_no int NOT NULL CHECK (round_no >= 1),
  balance numeric(14,2) NOT NULL CHECK (balance > 0),
  counted boolean NOT NULL DEFAULT true,
  PRIMARY KEY (letter_id, patient_type, ref)
);
CREATE UNIQUE INDEX ar_dunning_item_round_uq ON ar_dunning_item (patient_type, ref, round_no) WHERE counted;

-- สถานะเรียกเก็บหน่วยงานของหนี้สิทธิ 16/44 (ใบลูกหนี้ .106/.107) สถานะปัจจุบัน = แถวล่าสุดต่อหนี้
--   billed = เรียกเก็บหน่วยงานแล้ว, refused = หน่วยงานไม่จ่าย (ต้องมีเหตุผล) ทวงผู้ป่วยได้เมื่อสถานะปัจจุบันเป็น refused เท่านั้น
CREATE TABLE ar_agency_status_log (
  id bigserial PRIMARY KEY,
  patient_type text NOT NULL CHECK (patient_type IN ('OP', 'IP')),
  ref text NOT NULL,
  status text NOT NULL CHECK (status IN ('billed', 'refused')),
  status_date date NOT NULL,
  note text NOT NULL DEFAULT '',
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'refused' OR btrim(note) <> '')
);
CREATE INDEX ar_agency_status_log_ref_idx ON ar_agency_status_log (patient_type, ref, id DESC);

-- บันทึกการส่งและสถานะหน่วยงานต่อท้ายอย่างเดียว
CREATE FUNCTION ar_dunning_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% ต่อท้ายอย่างเดียว แก้หรือลบไม่ได้', TG_TABLE_NAME;
END $$;
CREATE TRIGGER ar_dunning_letter_append_only BEFORE UPDATE OR DELETE ON ar_dunning_letter FOR EACH ROW EXECUTE FUNCTION ar_dunning_append_only();
CREATE TRIGGER ar_dunning_item_append_only BEFORE UPDATE OR DELETE ON ar_dunning_item FOR EACH ROW EXECUTE FUNCTION ar_dunning_append_only();
CREATE TRIGGER ar_agency_status_log_append_only BEFORE UPDATE OR DELETE ON ar_agency_status_log FOR EACH ROW EXECUTE FUNCTION ar_dunning_append_only();
