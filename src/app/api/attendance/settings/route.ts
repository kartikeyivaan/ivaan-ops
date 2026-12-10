import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { extractClientIp, isValidIpOrCidr } from "@/lib/attendance-geo";
import { canManageAttendanceAdmin, canManageAttendanceSettings } from "@/lib/attendance-permissions";
import { getActiveLocation, getOrCreateAttendanceSettings } from "@/lib/attendance-punch-service";
import { prisma } from "@/lib/prisma";

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:mm");

const settingsSchema = z
  .object({
    defaultShiftStart: hhmm,
    defaultShiftEnd: hhmm,
    lateGraceMinutes: z.number().int().min(0).max(240),
    earlyGraceMinutes: z.number().int().min(0).max(240),
    veryLateLimitMinutes: z.number().int().min(1).max(480),
    marksPerPenalty: z.number().int().min(1).max(31),
    penaltyDays: z.number().min(0).max(10),
    absenceCostDays: z.number().min(0).max(10),
    correctionWindowDays: z.number().int().min(0).max(90),
    leaveBackdateWindowDays: z.number().int().min(0).max(90),
    punchesPerWindow: z.number().int().min(1).max(100),
  })
  .partial();

const locationSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    radiusM: z.number().int().min(10).max(5000),
    maxAccuracyM: z.number().int().min(5).max(1000),
    allowedIps: z
      .array(z.string().trim())
      .max(50)
      .refine((l) => l.every(isValidIpOrCidr), "Each entry must be an IPv4, IPv4/CIDR or IPv6 address"),
    /** Bump the secret version: invalidates every outstanding QR token. */
    rotateQrSecret: z.boolean(),
  })
  .partial();

const putSchema = z.object({
  settings: settingsSchema.optional(),
  location: locationSchema.optional(),
});

function serializeSettings(s: Awaited<ReturnType<typeof getOrCreateAttendanceSettings>>) {
  return {
    ...s,
    penaltyDays: Number(s.penaltyDays),
    absenceCostDays: Number(s.absenceCostDays),
  };
}

const forbidden = () =>
  NextResponse.json(
    { code: "FORBIDDEN", message: "You do not have permission for this action." },
    { status: 403 },
  );

export async function GET() {
  const session = await auth();
  // HR gets read-only access so the admin screen can show the current QR switch and rules.
  if (!session?.user || !canManageAttendanceAdmin(session.user.roles)) return forbidden();
  const [settings, location] = await Promise.all([
    getOrCreateAttendanceSettings(prisma),
    getActiveLocation(prisma),
  ]);
  return NextResponse.json({
    settings: serializeSettings(settings),
    location,
    canEdit: canManageAttendanceSettings(session.user.roles),
    // The IP the server sees for this request, so setup (and ATTENDANCE_TRUSTED_PROXY_HOPS) can be checked.
    detectedIp: extractClientIp(await headers()),
  });
}

export async function PUT(request: Request) {
  const session = await auth();
  if (!session?.user || !canManageAttendanceSettings(session.user.roles)) return forbidden();

  const parsed = putSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { code: "VALIDATION_ERROR", message: "Invalid settings.", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const { settings: settingsPatch, location: locationPatch } = parsed.data;

  const current = await getOrCreateAttendanceSettings(prisma);
  let updatedSettings = current;
  if (settingsPatch && Object.keys(settingsPatch).length) {
    updatedSettings = await prisma.attendanceSettings.update({
      where: { id: current.id },
      data: { ...settingsPatch, updatedById: session.user.id },
    });
    await writeAuditLog({
      tableName: "attendance_settings",
      recordId: current.id,
      action: "UPDATE",
      performedBy: session.user.id,
      oldValue: serializeSettings(current) as never,
      newValue: serializeSettings(updatedSettings) as never,
      reference: "SETTINGS",
    });
  }

  let location = await getActiveLocation(prisma);
  if (locationPatch && Object.keys(locationPatch).length) {
    const { rotateQrSecret, ...fields } = locationPatch;
    if (!location) {
      if (
        fields.latitude === undefined ||
        fields.longitude === undefined ||
        !fields.name
      ) {
        return NextResponse.json(
          { code: "VALIDATION_ERROR", message: "Office name, latitude and longitude are required to create the location." },
          { status: 400 },
        );
      }
      location = await prisma.attendanceLocation.create({
        data: {
          name: fields.name,
          latitude: fields.latitude,
          longitude: fields.longitude,
          radiusM: fields.radiusM ?? 100,
          maxAccuracyM: fields.maxAccuracyM ?? 100,
          allowedIps: fields.allowedIps ?? [],
        },
      });
      await writeAuditLog({
        tableName: "attendance_locations",
        recordId: location.id,
        action: "CREATE",
        performedBy: session.user.id,
        newValue: { ...fields } as never,
        reference: "LOCATION",
      });
    } else {
      const before = location;
      location = await prisma.attendanceLocation.update({
        where: { id: before.id },
        data: {
          ...fields,
          ...(rotateQrSecret ? { qrSecretVersion: { increment: 1 } } : {}),
        },
      });
      await writeAuditLog({
        tableName: "attendance_locations",
        recordId: before.id,
        action: "UPDATE",
        performedBy: session.user.id,
        oldValue: { ...before } as never,
        newValue: { ...location, rotatedQrSecret: Boolean(rotateQrSecret) } as never,
        reference: rotateQrSecret ? "LOCATION_QR_ROTATE" : "LOCATION",
      });
    }
  }

  return NextResponse.json({ settings: serializeSettings(updatedSettings), location });
}
