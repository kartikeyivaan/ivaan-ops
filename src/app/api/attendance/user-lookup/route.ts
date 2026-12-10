import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { attendanceErrorResponse } from "@/lib/attendance-employee-service";
import { lookupUsers } from "@/lib/attendance-lookup-service";
import { canManageAttendanceAdmin } from "@/lib/attendance-permissions";
import { prisma } from "@/lib/prisma";

/** GET ?q= : active users (id, name, email only) for HR pickers. HR and Super Admin. */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user || !canManageAttendanceAdmin(session.user.roles)) {
    return NextResponse.json(
      { code: "FORBIDDEN", message: "You do not have permission for this action." },
      { status: 403 },
    );
  }
  try {
    const q = new URL(request.url).searchParams.get("q");
    return NextResponse.json({ items: await lookupUsers(prisma, q) });
  } catch (error) {
    return attendanceErrorResponse(error);
  }
}
