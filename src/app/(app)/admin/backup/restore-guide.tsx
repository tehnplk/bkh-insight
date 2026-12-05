import type { ReactNode } from "react";
import { CopyButton } from "@/components/copy-button/copy-button";

// สรุปจาก deploy/RESTORE.md (ฉบับเต็ม) แก้ไฟล์นั้นต้องแก้ที่นี่ด้วย ตรวจกับ scripts/restore-db.sh
const SERVER_DIR = "/var/www/bkh-insight";

const C = ({ children }: { children: ReactNode }) => <code className="font-mono">{children}</code>;

function Cmd({ children }: { children: string }) {
  return (
    <div className="flex items-start gap-1 rounded-md border border-line bg-surface-sunken py-1.5 pl-3 pr-1.5">
      <pre className="min-w-0 flex-1 overflow-x-auto whitespace-pre font-mono text-sm">{children}</pre>
      <CopyButton value={children} label="คำสั่ง" />
    </div>
  );
}

const H3 = ({ children }: { children: ReactNode }) => <h3 className="font-medium">{children}</h3>;
const Steps = ({ children }: { children: ReactNode }) => <ol className="flex list-decimal flex-col gap-2 pl-5 marker:text-muted">{children}</ol>;
const Block = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="flex flex-col gap-2">
    <H3>{title}</H3>
    {children}
  </div>
);

export function RestoreGuide() {
  return (
    <section aria-labelledby="restore" className="rounded-lg border border-line">
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-4 py-3 outline-none hover:bg-surface-sunken focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <h2 id="restore" className="text-title">วิธีกู้คืน</h2>
          <span className="text-sm text-muted group-open:hidden">แสดง</span>
          <span className="hidden text-sm text-muted group-open:inline">ซ่อน</span>
        </summary>

        <div className="flex flex-col gap-5 border-t border-line p-4 text-sm">
          <Block title="กู้ทั้งฐาน (ทางหลัก)">
            <Steps>
              <li>
                เตรียมไฟล์สำรอง: ใช้ไฟล์ที่อยู่บน server หรือ <C>scp</C> ไฟล์ที่ดาวน์โหลดเก็บไว้ขึ้นไป และหารหัสกู้คืนที่เก็บไว้นอก server
              </li>
              <li>
                SSH เข้า server แล้วรัน
                <div className="mt-1.5">
                  <Cmd>{`sudo bash ${SERVER_DIR}/scripts/restore-db.sh`}</Cmd>
                </div>
              </li>
              <li>ใส่รหัสกู้คืน (ผิด 3 ครั้งสคริปต์ออก) แล้วเลือกโหมด <C>3</C> กู้ทั้งฐาน</li>
              <li>เลือกไฟล์จากรายการหรือพิมพ์ path สคริปต์ตรวจ SHA-256 ไม่ตรงจะหยุด ไม่มี sidecar ต้องพิมพ์ <C>ใช้</C> ยืนยัน</li>
              <li>พิมพ์ชื่อฐานยืนยัน สคริปต์กู้ลงฐานใหม่ก่อน แล้วหยุดแอป สำรองสภาพปัจจุบัน สลับชื่อ เปิดแอปคืน และตรวจ <C>/login</C></li>
              <li>
                ฐานเดิมถูกเก็บเป็น <C>{"<ฐาน>_before_<เวลา>"}</C> ไม่ลบ ขั้นไหนล้มฐานเดิมไม่เปลี่ยน จบแล้วสคริปต์พิมพ์คำสั่งย้อนกลับและคำสั่งลบฐานเดิม
              </li>
              <li>
                รัน migration ในฐานะผู้ใช้ของแอป แล้วทำ “ตรวจหลังกู้” ด้านล่าง
                <div className="mt-1.5">
                  <Cmd>{`cd ${SERVER_DIR} && npm run db:migrate`}</Cmd>
                </div>
              </li>
            </Steps>
          </Block>

          <Block title="โหมดอื่นของเครื่องมือเดียวกัน">
            <ul className="flex list-disc flex-col gap-1.5 pl-5 marker:text-muted">
              <li><C>1</C> ทดสอบกู้: กู้ลงฐานชั่วคราว เทียบจำนวนแถวกับฐานปัจจุบัน แล้วลบ ไม่กระทบฐานจริง</li>
              <li><C>2</C> กู้บางตาราง: เลือกตาราง กู้ลงฐานชั่วคราว <C>{"<ฐาน>_restore_<เวลา>"}</C> แล้วคัดข้อมูลเข้าฐานจริงเอง ตาราง <C>ar_ledger</C> มี trigger กันแก้แถวในงวดที่ปิดแล้ว ต้องคิดเรื่องนี้ตอนนำข้อมูลเข้า</li>
            </ul>
          </Block>

          <Block title="ตรวจหลังกู้">
            <ul className="flex list-disc flex-col gap-1.5 pl-5 marker:text-muted">
              <li>login แล้วเปิด <C>/api/example/db-health</C> ต้องเชื่อมต่อได้ทั้งสองฐาน</li>
              <li>นับแถวตารางหลัก (<C>ar_ledger</C>, <C>stm_row</C>, <C>rep_row</C>, <C>users</C>) เทียบกับการ์ด “ทดสอบกู้คืนล่าสุด” ด้านบน</li>
              <li>เปิด <C>/fund/ar-ledger</C> ดูยอดคงเหลือ และ <C>/admin/ar-periods</C> ดูว่างวดที่ปิดตรงกับที่ควรเป็น</li>
            </ul>
          </Block>

          <Block title="เครื่องมือใช้ไม่ได้ (ฐานอยู่คนละเครื่อง หรือไฟล์ใช้ BACKUP_PASSWORD เดิม)">
            <Steps>
              <li>
                เทียบ SHA-256 กับค่าในตารางไฟล์สำรอง แล้วถอดรหัส (ถามรหัสผ่าน <C>BACKUP_PASSWORD</C> ของวันที่สำรอง)
                <div className="mt-1.5">
                  <Cmd>{`sha256sum <ไฟล์>.dump.gpg\ngpg -d -o insight.dump <ไฟล์>.dump.gpg\npg_restore --list insight.dump | head`}</Cmd>
                </div>
              </li>
              <li>
                หยุดแอปและสำรองสภาพปัจจุบันไว้อีกชุด (ถ้าฐานยังเปิดได้)
                <div className="mt-1.5">
                  <Cmd>{`bash scripts/backup-db.sh manual\nsudo systemctl stop bkh-insight bkh-insight-ar-sync.timer bkh-insight-backup.timer bkh-insight-backup-verify.timer`}</Cmd>
                </div>
              </li>
              <li>
                กู้ทับ (ฐานหายทั้งฐาน: สร้างใหม่ด้วย <C>sudo -u postgres createdb -O {"<INSIGHT_USER> <INSIGHT_DATABASE>"}</C> แล้วไม่ต้องใช้ <C>--clean</C>) ใส่รหัสผ่านฐานด้วย <C>PGPASSWORD=</C> นำหน้าหรือพิมพ์เมื่อถาม
                <div className="mt-1.5">
                  <Cmd>{`pg_restore --clean --if-exists --no-owner --no-acl -h <INSIGHT_HOST> -U <INSIGHT_USER> -d <INSIGHT_DATABASE> insight.dump`}</Cmd>
                </div>
              </li>
              <li>
                เปิดแอปคืน แล้วลบไฟล์ที่ถอดรหัสทันที เพราะไม่เข้ารหัสและมีข้อมูลทั้งฐาน จากนั้น “ตรวจหลังกู้”
                <div className="mt-1.5">
                  <Cmd>{`sudo systemctl start bkh-insight bkh-insight-ar-sync.timer bkh-insight-backup.timer bkh-insight-backup-verify.timer\nshred -u insight.dump`}</Cmd>
                </div>
              </li>
            </Steps>
          </Block>

          <p className="text-muted">ฉบับเต็ม (ติดตั้ง timer, ตั้งหรือเปลี่ยนรหัสผ่าน, กู้บางตารางด้วยมือ): <C>deploy/RESTORE.md</C> ใน repo</p>
        </div>
      </details>
    </section>
  );
}
