import { chiHandlers } from "../chi/handlers";

// ส่งเบิก สกส. ผู้ป่วยนอกประกันสังคม (SSOP) ; logic อยู่ที่ ../chi
const h = chiHandlers("ssop");
export const GET = h.GET;
export const POST = h.POST;
