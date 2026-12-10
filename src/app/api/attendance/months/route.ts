import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { attendanceErrorResponse, istToday } from "@/lib/attendance-employee-service";
import { listMonthStates } from "@/lib/attendance-month-service";
import { canViewAllAttendance } from "@/lib/attendance-permissions";
import { prisma } from "@/lib/prisma";

/** GET ?year=YYYY (default: current year). Months never finalized are OPEN. */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user || !canViewAllAttendance(session.user.roles)) {
    return NextResponse.json(
      { code: "FORBIDDEN", message: "You do not have permission for this action." },
      { status: 403 },
    );
  }
  const requested = Number(new URL(request.url).searchParams.get("year"));
  const year =
    Number.isInteger(requested) && requested > 1990 && requested < 2200
      ? requested
      : Number(istToday().slice(0, 4));
  try {
    return NextResponse.json({ year, items: await listMonthStates(prisma, year) });
  } catch (error) {
    return attendanceErrorResponse(error);
  }
}
