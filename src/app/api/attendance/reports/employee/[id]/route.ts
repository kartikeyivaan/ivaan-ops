import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import {
  attendanceErrorResponse,
  getEmployeeMonthDetail,
  parseReportQuery,
} from "@/lib/attendance-report-service";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ code: "UNAUTHORIZED", message: "Sign in required." }, { status: 401 });
  }
  try {
    const { id } = await params;
    const q = parseReportQuery(new URL(request.url).searchParams);
    return NextResponse.json(
      await getEmployeeMonthDetail({ userId: session.user.id, roles: session.user.roles }, id, q.month),
    );
  } catch (error) {
    return attendanceErrorResponse(error);
  }
}
