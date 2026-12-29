-- ค่าย AI ของช่องสั่งงาน (/admin/ai) ; ใช้ทีละค่าย (ai_setting.provider_id) เริ่มต้นปิด
--   key_cipher = AES-256-GCM base64(iv|tag|data) กุญแจแยกจาก AUTH_SECRET ผูกกับ base_url (src/app/api/ai/_lib/provider.ts)
--   ไม่เก็บข้อความคำสั่งหรือคำตอบของ AI
CREATE TABLE ai_provider (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  preset text NOT NULL CHECK (preset IN ('deepseek', 'openai', 'gemini', 'anthropic', 'custom')),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  base_url text NOT NULL CHECK (base_url LIKE 'https://%'),
  model text NOT NULL CHECK (length(model) BETWEEN 1 AND 100),
  key_cipher text NOT NULL,
  key_last4 text NOT NULL CHECK (length(key_last4) = 4),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ai_setting (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),  -- แถวเดียว
  enabled boolean NOT NULL DEFAULT false,
  provider_id integer REFERENCES ai_provider ON DELETE SET NULL,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO ai_setting DEFAULT VALUES;
