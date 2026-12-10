import { NextResponse } from "next/server";

import {
  attendanceRequestErrorResponse,
  withdrawCorrection,
} from "@/lib/attendance-correction-service";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ code: "UNAUTHORIZED", message: "Sign in required." }, { status: 401 });
  }
  const { id } = await context.params;
  try {
    const result = await withdrawCorrection(prisma, { actorUserId: session.user.id, id });
    return NextResponse.json(result);
  } catch (error) {
    return attendanceRequestErrorResponse(error, "withdrawCorrection");
  }
}
