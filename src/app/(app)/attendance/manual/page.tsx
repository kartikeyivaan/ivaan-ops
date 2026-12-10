import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { canEnterManualLogs, canFinalizeMonth } from "@/lib/attendance-permissions";
import { ManualAttendance } from "@/components/attendance/manual/manual-attendance";

export default async function ManualAttendancePage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  if (!canEnterManualLogs(session.user.roles)) redirect("/attendance");
  return <ManualAttendance canFinalize={canFinalizeMonth(session.user.roles)} />;
}
