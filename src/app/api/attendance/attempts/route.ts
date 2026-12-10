import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { canManageAttendanceAdmin } from "@/lib/attendance-permissions";
import { dateOnly } from "@/lib/attendance-punch-service";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  employeeId: z.string().uuid().optional(),
  failedCheck: z.enum(["IP", "GPS", "QR", "RULE"]).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user || !canManageAttendanceAdmin(session.user.roles)) {
    return NextResponse.json(
      { code: "FORBIDDEN", message: "You do not have permission for this action." },
      { status: 403 },
    );
  }
  const sp = new URL(request.url).searchParams;
  const parsed = querySchema.safeParse(Object.fromEntries(sp.entries()));
  if (!parsed.success) {
    return NextResponse.json(
      { code: "VALIDATION_ERROR", message: "Invalid filters.", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const q = parsed.data;
  // from / to are IST calendar dates; IST = UTC+5:30.
  const IST_MS = 5.5 * 3600_000;
  const where = {
    ...(q.employeeId ? { employeeId: q.employeeId } : {}),
    ...(q.failedCheck ? { failedCheck: q.failedCheck } : {}),
    ...(q.from || q.to
      ? {
          at: {
            ...(q.from ? { gte: new Date(dateOnly(q.from).getTime() - IST_MS) } : {}),
            ...(q.to ? { lt: new Date(dateOnly(q.to).getTime() + 24 * 3600_000 - IST_MS) } : {}),
          },
        }
      : {}),
  };
  const [items, total] = await Promise.all([
    prisma.attendanceAttempt.findMany({
      where,
      orderBy: { at: "desc" },
      take: q.limit,
      skip: q.offset,
      include: { employee: { select: { id: true, name: true, employeeCode: true } } },
    }),
    prisma.attendanceAttempt.count({ where }),
  ]);
  return NextResponse.json({ items, total });
}
