import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import {
  attendanceExportContentType,
  attendanceExportFilename,
  dailyGridTable,
  employeeDetailTable,
  monthlySummaryTable,
  toCsv,
  toXlsxBuffer,
} from "@/lib/attendance-export";
import {
  AttendanceReportError,
  attendanceErrorResponse,
  filtersFromQuery,
  getDailyGrid,
  getEmployeeMonthDetail,
  getMonthlySummary,
  parseReportQuery,
} from "@/lib/attendance-report-service";

/** GET ?report=monthly|daily|employee&month=YYYY-MM&format=csv|xlsx[&employeeId=...] */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ code: "UNAUTHORIZED", message: "Sign in required." }, { status: 401 });
  }
  const viewer = { userId: session.user.id, roles: session.user.roles };
  try {
    const q = parseReportQuery(new URL(request.url).searchParams);
    const format = q.format ?? "csv";
    const report = q.report ?? "monthly";
    const meta = { generatedBy: session.user.name ?? session.user.email ?? "Unknown" };

    let table;
    if (report === "monthly") {
      table = monthlySummaryTable(await getMonthlySummary(viewer, q.month, filtersFromQuery(q)), meta);
    } else if (report === "daily") {
      table = dailyGridTable(await getDailyGrid(viewer, q.month, filtersFromQuery(q)), meta);
    } else if (report === "employee") {
      if (!q.employeeId) {
        throw new AttendanceReportError("VALIDATION_ERROR", "employeeId is required for the employee report.", 400);
      }
      table = employeeDetailTable(await getEmployeeMonthDetail(viewer, q.employeeId, q.month), meta);
    } else {
      throw new AttendanceReportError("VALIDATION_ERROR", "report must be monthly, daily or employee.", 400);
    }

    const filename = attendanceExportFilename(report, q.month, format);
    const body = format === "csv" ? toCsv(table) : new Uint8Array(toXlsxBuffer(table));
    return new NextResponse(body, {
      headers: {
        "Content-Type": attendanceExportContentType(format),
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return attendanceErrorResponse(error);
  }
}
