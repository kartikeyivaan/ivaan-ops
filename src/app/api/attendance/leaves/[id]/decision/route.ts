import { NextResponse } from "next/server";
import { z } from "zod";

import { attendanceRequestErrorResponse } from "@/lib/attendance-correction-service";
import { decideLeave } from "@/lib/attendance-leave-service";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

const schema = z.object({
  decision: z.enum(["APPROVE", "REJECT"]),
  comment: z.string().trim().max(1000).nullish(),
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
      { code: "VALIDATION_ERROR", message: "Invalid decision.", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  try {
    const result = await decideLeave(prisma, {
      actorUserId: session.user.id,
      actorRoles: session.user.roles,
      id,
      decision: parsed.data.decision,
      comment: parsed.data.comment,
    });
    return NextResponse.json(result);
  } catch (error) {
    return attendanceRequestErrorResponse(error, "decideLeave");
  }
}
