import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import {
  decideNextPunch,
  checkEmployeeEligibility,
  getOrCreateAttendanceSettings,
  isMonthFinalized,
  istDateString,
  monthOfDate,
} from "@/lib/attendance-punch-service";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

function monthRange(month: string) {
  const [y, m] = month.split("-").map(Number);
  const start = new Date(Date.UTC(y, m - 1, 1));
  const end = new Date(Date.UTC(y, m, 1));
  return { start, end };
}

/** Today's state and this month's punch list. Deductions are computed elsewhere (calc engine). */
export async function GET() {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ code: "UNAUTHORIZED", message: "Sign in to continue." }, { status: 401 });
  }

  const now = new Date();
  const today = istDateString(now);
  const month = monthOfDate(today);

  const [employee, settings] = await Promise.all([
    prisma.attendanceEmployee.findUnique({ where: { userId: session.user.id } }),
    getOrCreateAttendanceSettings(prisma),
  ]);

  if (!employee) {
    return NextResponse.json({
      enrolled: false,
      qrRequired: settings.qrRequired,
      date: today,
      month,
      employee: null,
      today: null,
      punches: [],
    });
  }

  const { start, end } = monthRange(month);
  const monthPunches = await prisma.attendancePunch.findMany({
    where: { employeeId: employee.id, voidedAt: null, date: { gte: start, lt: end } },
    orderBy: { at: "asc" },
    select: {
      id: true, date: true, type: true, at: true, source: true, qrVerified: true,
      latitude: true, longitude: true, accuracyM: true, distanceM: true,
    },
  });
  const punches = monthPunches.map((p) => ({ ...p, date: p.date.toISOString().slice(0, 10) }));
  const todays = punches.filter((p) => p.date === today);

  const eligibility = checkEmployeeEligibility(employee, today);
  const decision = decideNextPunch(todays, now);
  const finalized = await isMonthFinalized(prisma, today);
  const canPunch = !eligibility && decision.ok && !finalized;
  const inP = todays.find((p) => p.type === "IN");
  const outP = todays.find((p) => p.type === "OUT");

  return NextResponse.json({
    enrolled: true,
    qrRequired: settings.qrRequired,
    date: today,
    month,
    monthFinalized: finalized,
    employee: {
      id: employee.id,
      name: employee.name,
      mode: employee.mode,
      allowEitherCheck: employee.allowEitherCheck,
      shiftStart: employee.shiftStart,
      shiftEnd: employee.shiftEnd,
      weeklyOffDays: employee.weeklyOffDays,
    },
    today: {
      inAt: inP?.at ?? null,
      outAt: outP?.at ?? null,
      workedMinutes: inP && outP ? Math.max(0, Math.round((outP.at.getTime() - inP.at.getTime()) / 60000)) : null,
      incomplete: Boolean(inP && !outP),
      nextType: canPunch && decision.ok ? decision.type : null,
      canPunch,
      reason: eligibility ?? (finalized ? "Month is finalized" : decision.ok ? null : decision.message),
    },
    punches,
  });
}
