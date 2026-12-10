import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { canManageAttendanceAdmin, canManageAttendanceSettings } from "@/lib/attendance-permissions";
import { AttendanceAdmin } from "@/components/attendance/admin/attendance-admin";

export default async function AttendanceAdminPage() {
  const session = await auth();
  if (!session?.user || !canManageAttendanceAdmin(session.user.roles)) {
    redirect("/dashboard");
  }
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Attendance admin</h1>
        <p className="text-sm text-slate-500">
          Employees, office location, rules, QR, holidays and rejected punches.
        </p>
      </div>
      <AttendanceAdmin isSuperAdmin={canManageAttendanceSettings(session.user.roles)} />
    </div>
  );
}
