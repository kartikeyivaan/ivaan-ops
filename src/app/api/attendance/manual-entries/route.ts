import { NextResponse } from "next/server";
import { z } from "zod";

import {
  attendanceRequestErrorResponse,
  createManualEntry,
  toInstant,
} from "@/lib/attendance-correction-service";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

const timeSchema = z.string().regex(/^(\d{1,2}:\d{2}|\d{4}-\d{2}-\d{2}T.+)$/, "Use HH:mm or an ISO time.");

const schema = z.object({
  employeeId: z.string().uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD."),
  inAt: timeSchema.nullish(),
  outAt: timeSchema.nullish(),
  reason: z.string().trim().min(10, "Reason must be at least 10 characters."),
});

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ code: "UNAUTHORIZED", message: "Sign in required." }, { status: 401 });
  }
  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { code: "VALIDATION_ERROR", message: "Invalid manual entry.", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const d = parsed.data;
  try {
    const result = await createManualEntry(prisma, {
      actorUserId: session.user.id,
      actorRoles: session.user.roles,
      employeeId: d.employeeId,
      date: d.date,
      inAt: d.inAt ? toInstant(d.date, d.inAt) : null,
      outAt: d.outAt ? toInstant(d.date, d.outAt) : null,
      reason: d.reason,
    });
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return attendanceRequestErrorResponse(error, "createManualEntry");
  }
}
