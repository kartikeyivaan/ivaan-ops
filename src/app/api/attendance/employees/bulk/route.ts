import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import {
  addUsersAsEmployees,
  addUsersSchema,
  attendanceErrorResponse,
} from "@/lib/attendance-employee-service";
import { canManageAttendanceSettings } from "@/lib/attendance-permissions";
import { prisma } from "@/lib/prisma";

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user || !canManageAttendanceSettings(session.user.roles)) {
    return NextResponse.json(
      { code: "FORBIDDEN", message: "You do not have permission for this action." },
      { status: 403 },
    );
  }
  const parsed = addUsersSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { code: "VALIDATION_ERROR", message: "Invalid employee data.", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  try {
    const result = await addUsersAsEmployees(prisma, parsed.data, {
      id: session.user.id,
      roles: session.user.roles,
    });
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return attendanceErrorResponse(error);
  }
}
