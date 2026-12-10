import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import {
  attendanceErrorResponse,
  filtersFromQuery,
  parseReportQuery,
  getCorrectionsRegister,
} from "@/lib/attendance-report-service";

export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ code: "UNAUTHORIZED", message: "Sign in required." }, { status: 401 });
  }
  const viewer = { userId: session.user.id, roles: session.user.roles };
  try {
    const q = parseReportQuery(new URL(request.url).searchParams);
    const period = { month: q.month, from: q.from, to: q.to };
    return NextResponse.json(
      await getCorrectionsRegister(viewer, period, { ...filtersFromQuery(q), status: q.status }),
    );
  } catch (error) {
    return attendanceErrorResponse(error);
  }
}
