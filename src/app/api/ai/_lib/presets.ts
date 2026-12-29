// ค่าย AI ที่ต่อได้ (โปรโตคอลเดียว: OpenAI-compatible chat completions) pure ใช้ร่วมกับหน้า /admin/ai

// เพดานความยาวคำตอบ: ค่ายที่ปิด thinking ไม่ได้นับ thinking รวมด้วย จึงต้องเผื่อ
const SHORT = 600;
const WITH_THINKING = 4000;

type Preset = {
  label: string;
  base_url: string;
  model: string;
  /** field ที่เพิ่มจาก model/messages เฉพาะที่ docs ของค่ายนั้นยืนยันว่ารับ */
  extra: (model: string) => Record<string, unknown>;
};
export type PresetKey = "deepseek" | "openai" | "gemini" | "anthropic" | "custom";

export const PRESETS: Record<PresetKey, Preset> = {
  // https://api-docs.deepseek.com/api/create-chat-completion ; json_object ต้องมีคำว่า json ใน prompt
  deepseek: {
    label: "DeepSeek",
    base_url: "https://api.deepseek.com",
    model: "deepseek-flash",
    extra: () => ({ max_tokens: SHORT, thinking: { type: "disabled" }, response_format: { type: "json_object" } }),
  },
  // https://developers.openai.com/api/docs/models/gpt-6-luna ; max_tokens เลิกใช้แล้ว ; reasoning_effort none ยืนยันเฉพาะรุ่นนี้
  openai: {
    label: "OpenAI",
    base_url: "https://api.openai.com/v1",
    model: "gpt-6-luna",
    extra: (model) => ({
      max_completion_tokens: WITH_THINKING,
      response_format: { type: "json_object" },
      ...(model === "gpt-6-luna" && { reasoning_effort: "none" }),
    }),
  },
  // https://aistudio.google.com/docs/openai ; docs ไม่ยืนยัน json_object จึงไม่ส่ง
  gemini: {
    label: "Google Gemini",
    base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-3.5-flash-lite",
    extra: () => ({ max_tokens: WITH_THINKING, reasoning_effort: "low" }),
  },
  // https://platform.claude.com/docs/en/api/openai-sdk ; response_format json_object ตอบ 400
  anthropic: {
    label: "Anthropic",
    base_url: "https://api.anthropic.com/v1",
    model: "claude-haiku-5-5",
    extra: () => ({ max_tokens: WITH_THINKING }),
  },
  custom: { label: "กำหนดเอง", base_url: "", model: "", extra: () => ({}) },
};

export const isPreset = (v: unknown): v is PresetKey => typeof v === "string" && Object.hasOwn(PRESETS, v);

export const BASE_URL_RULE = "Base URL ต้องเป็น https และเป็นชื่อโดเมนภายนอก (ไม่ใช่เลข IP หรือ localhost) ไม่มีชื่อผู้ใช้ รหัสผ่าน ? หรือ #";

/**
 * Base URL ที่ server ยอมส่ง key ไป (ตัด / ท้าย) ; ไม่ผ่าน = null
 * shortcut: ไม่ตรวจว่าชื่อโดเมนชี้ไป IP ภายในหรือไม่ ถ้าให้คนนอกจาก admin ตั้งค่าได้ต้องตรวจ DNS ตอนต่อด้วย
 */
export function parseBaseUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 200 || /[?#@\s\\]/.test(raw.trim())) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  const host = u.hostname.replace(/\.$/, "");
  // URL แปลง IP ทุกรูปแบบ (0x7f.1, 2130706433) เป็น a.b.c.d หรือ [v6] แล้ว ; โดเมนจริงมีจุดและส่วนท้ายขึ้นต้นด้วยตัวอักษร
  if (u.protocol !== "https:" || !/\.[a-z][a-z0-9-]*$/.test(host)) return null;
  if (/\.(localhost|local|internal|intranet|lan|home|corp|arpa)$/.test(host)) return null;
  u.hostname = host;
  return u.href.replace(/\/+$/, "");
}
