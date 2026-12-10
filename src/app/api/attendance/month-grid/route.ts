import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { attendanceErrorResponse } from "@/lib/attendance-employee-service";
import { getMonthGrid } from "@/lib/attendance-manual-service";
import { canEnterManualLogs } from "@/lib/attendance-permissions";
import { prisma } from "@/lib/prisma";

/** GET ?month=YYYY-MM */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user || !canEnterManualLogs(session.user.roles)) {
    return NextResponse.json(
      { code: "FORBIDDEN", message: "You do not have permission for this action." },
      { status: 403 },
    );
  }
  const month = new URL(request.url).searchParams.get("month");
  try {
    return NextResponse.json(await getMonthGrid(prisma, month ?? ""));
  } catch (error) {
    return attendanceErrorResponse(error);
  }
}
