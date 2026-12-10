import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { attendanceErrorResponse } from "@/lib/attendance-employee-service";
import { addHoliday, addHolidaySchema, listHolidays, removeHoliday } from "@/lib/attendance-month-service";
import { canManageAttendanceAdmin } from "@/lib/attendance-permissions";
import { prisma } from "@/lib/prisma";

const forbidden = () =>
  NextResponse.json(
    { code: "FORBIDDEN", message: "You do not have permission for this action." },
    { status: 403 },
  );

/** GET ?year=YYYY or ?month=YYYY-MM. Any signed-in staff may read the calendar. */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user) return forbidden();
  const sp = new URL(request.url).searchParams;
  const year = Number(sp.get("year"));
  try {
    const items = await listHolidays(prisma, {
      month: sp.get("month") ?? undefined,
      year: Number.isInteger(year) && year > 1990 && year < 2200 ? year : undefined,
    });
    return NextResponse.json({ items });
  } catch (error) {
    return attendanceErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user || !canManageAttendanceAdmin(session.user.roles)) return forbidden();
  const parsed = addHolidaySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { code: "VALIDATION_ERROR", message: "Invalid holiday.", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  try {
    const created = await addHoliday(prisma, parsed.data, {
      id: session.user.id,
      roles: session.user.roles,
    });
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    return attendanceErrorResponse(error);
  }
}

/** DELETE ?id=<holidayId> */
export async function DELETE(request: Request) {
  const session = await auth();
  if (!session?.user || !canManageAttendanceAdmin(session.user.roles)) return forbidden();
  const id = new URL(request.url).searchParams.get("id");
  if (!id) {
    return NextResponse.json({ code: "VALIDATION_ERROR", message: "id is required." }, { status: 400 });
  }
  try {
    return NextResponse.json(
      await removeHoliday(prisma, id, { id: session.user.id, roles: session.user.roles }),
    );
  } catch (error) {
    return attendanceErrorResponse(error);
  }
}
