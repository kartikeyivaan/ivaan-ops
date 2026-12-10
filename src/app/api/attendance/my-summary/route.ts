import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import {
  attendanceErrorResponse,
  getMySummary,
  parseReportQuery,
} from "@/lib/attendance-report-service";

/** The logged-in employee's own self-view (PRD 12.3). Only ever reads the caller's own record. */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ code: "UNAUTHORIZED", message: "Sign in required." }, { status: 401 });
  }
  try {
    const q = parseReportQuery(new URL(request.url).searchParams);
    return NextResponse.json(
      await getMySummary({ userId: session.user.id, roles: session.user.roles }, q.month),
    );
  } catch (error) {
    return attendanceErrorResponse(error);
  }
}
