import { Suspense } from "react";
import { redirect } from "next/navigation";
import { dashboardHref } from "@/app/api/fund/schemes/schemes";
import { fiscalYearOf, parseFiscalYear } from "@/app/api/fund/uc-dashboard/dashboard";
import { todayIso } from "@/lib/thai-date";

// ย้ายไป /fund/schemes/dashboard (dashboard รายสิทธิ) คงไว้ให้ bookmark เดิมยังใช้ได้ ; คง ?fy= ที่ยังใช้ได้
async function Go({ searchParams }: { searchParams: Promise<{ fy?: string | string[] }> }): Promise<never> {
  const { fy } = await searchParams;
  const parsed = typeof fy === "string" ? parseFiscalYear(fy, fiscalYearOf(todayIso())) : null;
  redirect(parsed ? dashboardHref("UCS", parsed) : "/fund/schemes/dashboard?scheme=UCS");
}

export default function Page(props: { searchParams: Promise<{ fy?: string | string[] }> }) {
  // อ่าน searchParams ต้องอยู่ใต้ Suspense (cacheComponents)
  return (
    <Suspense>
      <Go {...props} />
    </Suspense>
  );
}
