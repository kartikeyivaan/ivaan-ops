import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import {
  attendanceErrorResponse,
  getEmployee,
  linkLogin,
  linkLoginSchema,
  updateEmployee,
  updateEmployeeSchema,
} from "@/lib/attendance-employee-service";
import { canManageAttendanceAdmin, canViewEmployee } from "@/lib/attendance-permissions";
import { prisma } from "@/lib/prisma";

type RouteContext = { params: Promise<{ id: string }> };

const forbidden = () =>
  NextResponse.json(
    { code: "FORBIDDEN", message: "You do not have permission for this action." },
    { status: 403 },
  );
const validation = (error: { flatten: () => unknown }) =>
  NextResponse.json(
    { code: "VALIDATION_ERROR", message: "Invalid data.", details: error.flatten() },
    { status: 400 },
  );

export async function GET(_request: Request, context: RouteContext) {
  const session = await auth();
  if (!session?.user) return forbidden();
  const { id } = await context.params;
  try {
    const employee = await getEmployee(prisma, id);
    if (!employee) {
      return NextResponse.json({ code: "NOT_FOUND", message: "Attendance employee not found." }, { status: 404 });
    }
    const allowed = canViewEmployee({
      roles: session.user.roles,
      userId: session.user.id,
      employeeUserId: employee.userId,
      managerUserId: employee.reportsToId,
    });
    if (!allowed) return forbidden();
    return NextResponse.json(employee);
  } catch (error) {
    return attendanceErrorResponse(error);
  }
}

export async function PUT(request: Request, context: RouteContext) {
  const session = await auth();
  if (!session?.user || !canManageAttendanceAdmin(session.user.roles)) return forbidden();
  const parsed = updateEmployeeSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return validation(parsed.error);
  const { id } = await context.params;
  try {
    const updated = await updateEmployee(prisma, id, parsed.data, {
      id: session.user.id,
      roles: session.user.roles,
    });
    return NextResponse.json(updated);
  } catch (error) {
    return attendanceErrorResponse(error);
  }
}

/** POST /api/attendance/employees/[id]?action=link  body: { userId, effectiveFrom } */
export async function POST(request: Request, context: RouteContext) {
  const session = await auth();
  if (!session?.user || !canManageAttendanceAdmin(session.user.roles)) return forbidden();
  const action = new URL(request.url).searchParams.get("action");
  if (action !== "link") {
    return NextResponse.json({ code: "INVALID_ACTION", message: "Unknown action." }, { status: 400 });
  }
  const parsed = linkLoginSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return validation(parsed.error);
  const { id } = await context.params;
  try {
    const updated = await linkLogin(prisma, id, parsed.data, {
      id: session.user.id,
      roles: session.user.roles,
    });
    return NextResponse.json(updated);
  } catch (error) {
    return attendanceErrorResponse(error);
  }
}
