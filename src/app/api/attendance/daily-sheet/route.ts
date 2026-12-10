import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { attendanceErrorResponse } from "@/lib/attendance-employee-service";
import {
  bulkFillEntries,
  bulkFillSchema,
  getDailySheet,
  saveDailyEntries,
  saveEntriesSchema,
} from "@/lib/attendance-manual-service";
import { canEnterManualLogs } from "@/lib/attendance-permissions";
import { prisma } from "@/lib/prisma";

const forbidden = () =>
  NextResponse.json(
    { code: "FORBIDDEN", message: "You do not have permission for this action." },
    { status: 403 },
  );

/** GET ?date=YYYY-MM-DD */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user || !canEnterManualLogs(session.user.roles)) return forbidden();
  const date = new URL(request.url).searchParams.get("date");
  try {
    return NextResponse.json(await getDailySheet(prisma, date ?? ""));
  } catch (error) {
    return attendanceErrorResponse(error);
  }
}

/** PUT { date, entries: [...] }  or  { bulk: { employeeIds, dates, status, ... } } */
export async function PUT(request: Request) {
  const session = await auth();
  if (!session?.user || !canEnterManualLogs(session.user.roles)) return forbidden();
  const body = await request.json().catch(() => ({}));
  const actor = { id: session.user.id, roles: session.user.roles };
  try {
    if (body && typeof body === "object" && "bulk" in body) {
      const parsed = z.object({ bulk: bulkFillSchema }).safeParse(body);
      if (!parsed.success) {
        return NextResponse.json(
          { code: "VALIDATION_ERROR", message: "Invalid bulk fill data.", details: parsed.error.flatten() },
          { status: 400 },
        );
      }
      return NextResponse.json(await bulkFillEntries(prisma, parsed.data.bulk, actor));
    }
    const parsed = saveEntriesSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "Invalid entries.", details: parsed.error.flatten() },
        { status: 400 },
      );
    }
    return NextResponse.json(await saveDailyEntries(prisma, parsed.data, actor));
  } catch (error) {
    return attendanceErrorResponse(error);
  }
}
