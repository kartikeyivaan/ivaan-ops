import { NextResponse } from "next/server";
import { z } from "zod";

import { attendanceRequestErrorResponse } from "@/lib/attendance-correction-service";
import { createLeave, listLeaves } from "@/lib/attendance-leave-service";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");

const listSchema = z.object({
  status: z.enum(["PENDING", "APPROVED", "REJECTED", "WITHDRAWN", "CANCELLED"]).optional(),
  employeeId: z.string().uuid().optional(),
  from: dateSchema.optional(),
  to: dateSchema.optional(),
  pendingForMe: z.enum(["1", "true"]).optional(),
});

const createSchema = z.object({
  fromDate: dateSchema,
  toDate: dateSchema,
  dayPart: z.enum(["FULL_DAY", "FIRST_HALF", "SECOND_HALF"]).default("FULL_DAY"),
  category: z.enum(["PERSONAL", "MEDICAL", "FAMILY", "OTHER"]),
  reason: z.string().trim().min(10, "Reason must be at least 10 characters."),
});

export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ code: "UNAUTHORIZED", message: "Sign in required." }, { status: 401 });
  }
  const parsed = listSchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) {
    return NextResponse.json(
      { code: "VALIDATION_ERROR", message: "Invalid filters.", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  try {
    const items = await listLeaves(prisma, {
      actorUserId: session.user.id,
      actorRoles: session.user.roles,
      ...parsed.data,
      pendingForMe: Boolean(parsed.data.pendingForMe),
    });
    return NextResponse.json({ items });
  } catch (error) {
    return attendanceRequestErrorResponse(error, "listLeaves");
  }
}

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ code: "UNAUTHORIZED", message: "Sign in required." }, { status: 401 });
  }
  const parsed = createSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { code: "VALIDATION_ERROR", message: "Invalid leave request.", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  try {
    const created = await createLeave(prisma, { actorUserId: session.user.id, ...parsed.data });
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    return attendanceRequestErrorResponse(error, "createLeave");
  }
}
