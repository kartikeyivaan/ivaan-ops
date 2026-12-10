import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import {
  attendanceErrorResponse,
  createEmployee,
  createEmployeeSchema,
  listEmployees,
} from "@/lib/attendance-employee-service";
import { canManageAttendanceAdmin, canViewAllAttendance } from "@/lib/attendance-permissions";
import { prisma } from "@/lib/prisma";

const forbidden = () =>
  NextResponse.json(
    { code: "FORBIDDEN", message: "You do not have permission for this action." },
    { status: 403 },
  );

export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user || !canViewAllAttendance(session.user.roles)) return forbidden();
  try {
    const sp = new URL(request.url).searchParams;
    const mode = sp.get("mode");
    const active = sp.get("active");
    const items = await listEmployees(prisma, {
      mode: mode === "SELF" || mode === "MANUAL" ? mode : undefined,
      active: active === null ? undefined : active === "true",
      q: sp.get("q")?.trim() || undefined,
    });
    return NextResponse.json({ items });
  } catch (error) {
    return attendanceErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user || !canManageAttendanceAdmin(session.user.roles)) return forbidden();
  const parsed = createEmployeeSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { code: "VALIDATION_ERROR", message: "Invalid employee data.", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  try {
    const created = await createEmployee(prisma, parsed.data, {
      id: session.user.id,
      roles: session.user.roles,
    });
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    return attendanceErrorResponse(error);
  }
}
