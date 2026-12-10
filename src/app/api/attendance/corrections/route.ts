import { NextResponse } from "next/server";
import { z } from "zod";

import {
  attendanceRequestErrorResponse,
  createCorrection,
  listCorrections,
  toInstant,
} from "@/lib/attendance-correction-service";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");
/** "HH:mm" (local, Asia/Kolkata) or an ISO instant with offset. */
const timeSchema = z.string().regex(/^(\d{1,2}:\d{2}|\d{4}-\d{2}-\d{2}T.+)$/, "Use HH:mm or an ISO time.");

const listSchema = z.object({
  status: z.enum(["PENDING", "APPROVED", "REJECTED", "WITHDRAWN"]).optional(),
  employeeId: z.string().uuid().optional(),
  from: dateSchema.optional(),
  to: dateSchema.optional(),
  pendingForMe: z.enum(["1", "true"]).optional(),
});

const createSchema = z.object({
  date: dateSchema,
  type: z.enum([
    "MISSING_IN",
    "MISSING_OUT",
    "WRONG_IN_TIME",
    "WRONG_OUT_TIME",
    "FORGOT_TO_PUNCH",
    "WORKED_OUTSIDE_OFFICE",
  ]),
  proposedIn: timeSchema.nullish(),
  proposedOut: timeSchema.nullish(),
  reason: z.string().trim().min(10, "Reason must be at least 10 characters."),
  attachmentUrl: z.string().url().nullish(),
});

export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ code: "UNAUTHORIZED", message: "Sign in required." }, { status: 401 });
  }
  const { searchParams } = new URL(request.url);
  const parsed = listSchema.safeParse(Object.fromEntries(searchParams));
  if (!parsed.success) {
    return NextResponse.json(
      { code: "VALIDATION_ERROR", message: "Invalid filters.", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  try {
    const items = await listCorrections(prisma, {
      actorUserId: session.user.id,
      actorRoles: session.user.roles,
      ...parsed.data,
      pendingForMe: Boolean(parsed.data.pendingForMe),
    });
    return NextResponse.json({ items });
  } catch (error) {
    return attendanceRequestErrorResponse(error, "listCorrections");
  }
}

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ code: "UNAUTHORIZED", message: "Sign in required." }, { status: 401 });
  }
  const body = await request.json().catch(() => ({}));
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { code: "VALIDATION_ERROR", message: "Invalid correction request.", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const d = parsed.data;
  try {
    const created = await createCorrection(prisma, {
      actorUserId: session.user.id,
      date: d.date,
      type: d.type,
      proposedIn: d.proposedIn ? toInstant(d.date, d.proposedIn) : null,
      proposedOut: d.proposedOut ? toInstant(d.date, d.proposedOut) : null,
      reason: d.reason,
      attachmentUrl: d.attachmentUrl ?? null,
    });
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    return attendanceRequestErrorResponse(error, "createCorrection");
  }
}
