import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { attendanceErrorResponse } from "@/lib/attendance-employee-service";
import { finalizeMonth } from "@/lib/attendance-month-service";
import { canFinalizeMonth } from "@/lib/attendance-permissions";
import { prisma } from "@/lib/prisma";

type RouteContext = { params: Promise<{ month: string }> };

/** 409 NOT_ENTERED_DAYS carries details.notEntered: [{ employeeId, name, employeeCode, date }]. */
export async function POST(_request: Request, context: RouteContext) {
  const session = await auth();
  if (!session?.user || !canFinalizeMonth(session.user.roles)) {
    return NextResponse.json(
      { code: "FORBIDDEN", message: "Only Super Admin can finalize a month." },
      { status: 403 },
    );
  }
  const { month } = await context.params;
  try {
    return NextResponse.json(
      await finalizeMonth(prisma, month, { id: session.user.id, roles: session.user.roles }),
    );
  } catch (error) {
    return attendanceErrorResponse(error);
  }
}
