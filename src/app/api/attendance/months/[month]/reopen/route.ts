import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { attendanceErrorResponse } from "@/lib/attendance-employee-service";
import { reopenMonth, reopenSchema } from "@/lib/attendance-month-service";
import { canFinalizeMonth } from "@/lib/attendance-permissions";
import { prisma } from "@/lib/prisma";

type RouteContext = { params: Promise<{ month: string }> };

/** Body: { reason }. */
export async function POST(request: Request, context: RouteContext) {
  const session = await auth();
  if (!session?.user || !canFinalizeMonth(session.user.roles)) {
    return NextResponse.json(
      { code: "FORBIDDEN", message: "Only Super Admin can reopen a month." },
      { status: 403 },
    );
  }
  const parsed = reopenSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { code: "VALIDATION_ERROR", message: "A reason is required.", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const { month } = await context.params;
  try {
    return NextResponse.json(
      await reopenMonth(prisma, month, parsed.data.reason, {
        id: session.user.id,
        roles: session.user.roles,
      }),
    );
  } catch (error) {
    return attendanceErrorResponse(error);
  }
}
