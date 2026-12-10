import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { canManageAttendanceSettings } from "@/lib/attendance-permissions";
import { prisma } from "@/lib/prisma";
import { ROLES } from "@/lib/rbac";

const passwordSchema = z.string().min(10, "Password must be at least 10 characters").max(128);

const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create"),
    email: z.string().trim().email().max(200),
    name: z.string().trim().min(1).max(120).optional(),
    password: passwordSchema,
  }),
  z.object({ action: z.literal("disable") }),
  z.object({ action: z.literal("enable") }),
  z.object({ action: z.literal("reset-password"), password: passwordSchema }),
]);

const forbidden = () =>
  NextResponse.json(
    { code: "FORBIDDEN", message: "You do not have permission for this action." },
    { status: 403 },
  );

async function findDisplayUser() {
  return prisma.user.findFirst({
    where: { roles: { some: { role: { name: ROLES.ATTENDANCE_DISPLAY } } } },
    select: { id: true, name: true, email: true, status: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
}

export async function GET() {
  const session = await auth();
  if (!session?.user || !canManageAttendanceSettings(session.user.roles)) return forbidden();
  const user = await findDisplayUser();
  return NextResponse.json({ account: user });
}

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user || !canManageAttendanceSettings(session.user.roles)) return forbidden();

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { code: "VALIDATION_ERROR", message: "Invalid request.", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const data = parsed.data;
  const existing = await findDisplayUser();

  if (data.action === "create") {
    if (existing) {
      return NextResponse.json(
        { code: "ALREADY_EXISTS", message: "An Attendance Display account already exists." },
        { status: 409 },
      );
    }
    const email = data.email.toLowerCase();
    if (await prisma.user.findUnique({ where: { email } })) {
      return NextResponse.json(
        { code: "DUPLICATE_EMAIL", message: "A user with this email already exists." },
        { status: 409 },
      );
    }
    const role = await prisma.role.upsert({
      where: { name: ROLES.ATTENDANCE_DISPLAY },
      update: {},
      create: { name: ROLES.ATTENDANCE_DISPLAY, description: "QR display screen login only" },
    });
    const passwordHash = await bcrypt.hash(data.password, 12);
    // No company membership and no attendance employee record, by design (PRD 7.3).
    const user = await prisma.user.create({
      data: {
        name: data.name ?? "Attendance Display",
        email,
        passwordHash,
        mustChangePassword: false,
        passwordChangedAt: new Date(),
        status: "ACTIVE",
        roles: { create: [{ roleId: role.id }] },
      },
      select: { id: true, name: true, email: true, status: true },
    });
    await writeAuditLog({
      tableName: "users",
      recordId: user.id,
      action: "CREATE",
      performedBy: session.user.id,
      newValue: { name: user.name, email: user.email, status: user.status, role: ROLES.ATTENDANCE_DISPLAY },
      reference: "ATTENDANCE_DISPLAY_CREATE",
    });
    return NextResponse.json({ account: user }, { status: 201 });
  }

  if (!existing) {
    return NextResponse.json(
      { code: "NOT_FOUND", message: "No Attendance Display account exists." },
      { status: 404 },
    );
  }

  if (data.action === "disable" || data.action === "enable") {
    const status = data.action === "disable" ? "INACTIVE" : "ACTIVE";
    const user = await prisma.user.update({
      where: { id: existing.id },
      data: { status, ...(status === "ACTIVE" ? { failedLoginAttempts: 0, lockedUntil: null } : {}) },
      select: { id: true, name: true, email: true, status: true },
    });
    await writeAuditLog({
      tableName: "users",
      recordId: user.id,
      action: "UPDATE",
      performedBy: session.user.id,
      oldValue: { status: existing.status },
      newValue: { status: user.status },
      reference: data.action === "disable" ? "ATTENDANCE_DISPLAY_DISABLE" : "ATTENDANCE_DISPLAY_ENABLE",
    });
    return NextResponse.json({ account: user });
  }

  const passwordHash = await bcrypt.hash(data.password, 12);
  const user = await prisma.user.update({
    where: { id: existing.id },
    data: {
      passwordHash,
      mustChangePassword: false,
      passwordChangedAt: new Date(),
      failedLoginAttempts: 0,
      lockedUntil: null,
    },
    select: { id: true, name: true, email: true, status: true },
  });
  await writeAuditLog({
    tableName: "users",
    recordId: user.id,
    action: "UPDATE",
    performedBy: session.user.id,
    newValue: { passwordReset: true },
    reference: "ATTENDANCE_DISPLAY_RESET_PASSWORD",
  });
  return NextResponse.json({ account: user });
}
