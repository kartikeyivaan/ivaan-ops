import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { attendanceErrorResponse } from "@/lib/attendance-employee-service";
import { listEmployeePunches } from "@/lib/attendance-lookup-service";
import { canManageAttendanceAdmin } from "@/lib/attendance-permissions";
import { prisma } from "@/lib/prisma";

/** GET ?date=YYYY-MM-DD : punches of one employee for a date. HR and Super Admin. */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user || !canManageAttendanceAdmin(session.user.roles)) {
    return NextResponse.json(
      { code: "FORBIDDEN", message: "You do not have permission for this action." },
      { status: 403 },
    );
  }
  const { id } = await context.params;
  try {
    const date = new URL(request.url).searchParams.get("date");
    return NextResponse.json({ items: await listEmployeePunches(prisma, id, date) });
  } catch (error) {
    return attendanceErrorResponse(error);
  }
}
