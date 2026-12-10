import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { extractClientIp } from "@/lib/attendance-geo";
import { recordPunch } from "@/lib/attendance-punch-service";
import { prisma } from "@/lib/prisma";

const punchSchema = z.object({
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  accuracy: z.number().min(0).nullable().optional(),
  qrToken: z.string().max(200).nullable().optional(),
});

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ code: "UNAUTHORIZED", message: "Sign in to continue." }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ code: "VALIDATION_ERROR", message: "Invalid request body." }, { status: 400 });
  }
  const parsed = punchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { code: "VALIDATION_ERROR", message: "Invalid punch data.", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    const result = await recordPunch(prisma, {
      userId: session.user.id,
      ip: extractClientIp(request.headers),
      lat: parsed.data.lat ?? null,
      lng: parsed.data.lng ?? null,
      accuracyM: parsed.data.accuracy ?? null,
      qrToken: parsed.data.qrToken ?? null,
    });
    if (!result.ok) {
      return NextResponse.json(
        { code: result.code, message: result.message, failedCheck: result.failedCheck },
        { status: result.status },
      );
    }
    return NextResponse.json(result.punch, { status: 201 });
  } catch (error) {
    console.error("POST /api/attendance/punch failed:", error);
    return NextResponse.json({ code: "SERVER_ERROR", message: "Could not record the punch." }, { status: 500 });
  }
}
