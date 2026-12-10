import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { canManageAttendanceSettings } from "@/lib/attendance-permissions";
import { ReportsHub } from "@/components/attendance/reports/reports-hub";

export default async function AttendanceReportsPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  return <ReportsHub isSuperAdmin={canManageAttendanceSettings(session.user.roles)} />;
}
