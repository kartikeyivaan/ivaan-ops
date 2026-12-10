import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { extractClientIp, matchesAllowedIp } from "@/lib/attendance-geo";
import { canShowQrDisplay } from "@/lib/attendance-permissions";
import { QR_WINDOW_SECONDS, createQrToken, getQrSecret } from "@/lib/attendance-qr";
import { getActiveLocation, getOrCreateAttendanceSettings } from "@/lib/attendance-punch-service";
import { prisma } from "@/lib/prisma";
import { isAttendanceDisplayOnly } from "@/lib/rbac";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET() {
  const session = await auth();
  if (!session?.user || !canShowQrDisplay(session.user.roles)) {
    return NextResponse.json(
      { code: "FORBIDDEN", message: "You do not have permission for this action." },
      { status: 403 },
    );
  }

  const settings = await getOrCreateAttendanceSettings(prisma);
  const location = await getActiveLocation(prisma);
  if (!settings.qrRequired) {
    return NextResponse.json(
      { qrRequired: false, officeName: location?.name ?? null },
      { headers: NO_STORE },
    );
  }
  // The token proves physical presence: only the dedicated display login may fetch it from anywhere.
  // A Super Admin session gets it only from an allowed office IP, never remotely.
  if (!isAttendanceDisplayOnly(session.user.roles)) {
    const clientIp = extractClientIp(await headers());
    if (!location || !matchesAllowedIp(clientIp, location.allowedIps)) {
      return NextResponse.json(
        { code: "FORBIDDEN", message: "The QR code can be shown only by the display login or from the office network." },
        { status: 403, headers: NO_STORE },
      );
    }
  }
  if (!location) {
    return NextResponse.json(
      { code: "NOT_CONFIGURED", message: "Office location is not set up." },
      { status: 409, headers: NO_STORE },
    );
  }
  if (!getQrSecret()) {
    return NextResponse.json(
      { code: "QR_NOT_CONFIGURED", message: "ATTENDANCE_QR_SECRET is not configured." },
      { status: 500, headers: NO_STORE },
    );
  }

  const t = createQrToken({ locationId: location.id, secretVersion: location.qrSecretVersion });
  return NextResponse.json(
    {
      qrRequired: true,
      token: t.token,
      window: t.window,
      windowSeconds: QR_WINDOW_SECONDS,
      expiresAt: t.expiresAt,
      secondsRemaining: t.secondsRemaining,
      officeName: location.name,
    },
    { headers: NO_STORE },
  );
}
