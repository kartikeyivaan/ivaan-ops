import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import {
  attendanceErrorResponse,
  filtersFromQuery,
  parseReportQuery,
  getRejectedPunchLog,
} from "@/lib/attendance-report-service";

export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ code: "UNAUTHORIZED", message: "Sign in required." }, { status: 401 });
  }
  const viewer = { userId: session.user.id, roles: session.user.roles };
  try {
    const q = parseReportQuery(new URL(request.url).searchParams);
    return NextResponse.json(await getRejectedPunchLog(viewer, q.month, filtersFromQuery(q)));
  } catch (error) {
    return attendanceErrorResponse(error);
  }
}
