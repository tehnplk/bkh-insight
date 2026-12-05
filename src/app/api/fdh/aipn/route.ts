import { chiHandlers } from "../chi/handlers";

// ส่งเบิก สกส. ผู้ป่วยในประกันสังคม (AIPN) ; logic อยู่ที่ ../chi
const h = chiHandlers("aipn");
export const GET = h.GET;
export const POST = h.POST;
