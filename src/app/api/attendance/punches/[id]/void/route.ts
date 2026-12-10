import { NextResponse } from "next/server";
import { z } from "zod";

import { attendanceRequestErrorResponse, voidPunch } from "@/lib/attendance-correction-service";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

const schema = z.object({
  reason: z.string().trim().min(10, "Reason must be at least 10 characters."),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ code: "UNAUTHORIZED", message: "Sign in required." }, { status: 401 });
  }
  const { id } = await context.params;
  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { code: "VALIDATION_ERROR", message: "A reason is required.", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  try {
    const result = await voidPunch(prisma, {
      actorUserId: session.user.id,
      actorRoles: session.user.roles,
      punchId: id,
      reason: parsed.data.reason,
    });
    return NextResponse.json(result);
  } catch (error) {
    return attendanceRequestErrorResponse(error, "voidPunch");
  }
}
