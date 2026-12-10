import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { canToggleQrRequired } from "@/lib/attendance-permissions";
import { getQrSecret } from "@/lib/attendance-qr";
import { getOrCreateAttendanceSettings } from "@/lib/attendance-punch-service";
import { prisma } from "@/lib/prisma";

const schema = z.object({ qrRequired: z.boolean() });

export async function PUT(request: Request) {
  const session = await auth();
  if (!session?.user || !canToggleQrRequired(session.user.roles)) {
    return NextResponse.json(
      { code: "FORBIDDEN", message: "You do not have permission for this action." },
      { status: 403 },
    );
  }
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { code: "VALIDATION_ERROR", message: "qrRequired must be true or false.", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  if (parsed.data.qrRequired && !getQrSecret()) {
    return NextResponse.json(
      { code: "QR_NOT_CONFIGURED", message: "Set ATTENDANCE_QR_SECRET (16+ characters) on the server before requiring QR." },
      { status: 400 },
    );
  }

  const settings = await getOrCreateAttendanceSettings(prisma);
  const updated = await prisma.attendanceSettings.update({
    where: { id: settings.id },
    data: { qrRequired: parsed.data.qrRequired, updatedById: session.user.id },
  });
  if (settings.qrRequired !== updated.qrRequired) {
    await writeAuditLog({
      tableName: "attendance_settings",
      recordId: settings.id,
      action: "UPDATE",
      performedBy: session.user.id,
      oldValue: { qrRequired: settings.qrRequired },
      newValue: { qrRequired: updated.qrRequired },
      reference: "QR_REQUIRED",
    });
  }
  return NextResponse.json({ qrRequired: updated.qrRequired });
}
