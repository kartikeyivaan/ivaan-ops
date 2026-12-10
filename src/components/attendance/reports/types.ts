export interface Meta { month: string; monthState: "OPEN" | "FINALIZED"; provisional: boolean; generatedAt: string }

export interface SummaryRow {
  employeeId: string; name: string; employeeCode: string | null; mode: "SELF" | "MANUAL";
  calendarDays: number; present: number; halfDays: number; leave: number; holidays: number; weeklyOffs: number;
  absent: number; incomplete: number; notEntered: number; upcoming: number; lateMarks: number; earlyMarks: number;
  veryLateDays: number; deductions: number; payableDays: number; provisional: boolean;
}
export interface MonthlyReport extends Meta { rows: SummaryRow[] }

export interface GridRow {
  employeeId: string; name: string; employeeCode: string | null; mode: "SELF" | "MANUAL";
  cells: Array<{ code: string; manual: boolean }>;
}
export interface DailyReport extends Meta { dates: string[]; rows: GridRow[] }

export interface DetailDayRow {
  date: string; weekday: string; status: string; statusLabel: string; code: string;
  in: string | null; out: string | null; workedText: string; manual: boolean; remark: string;
  deduction: { days: number; reason: string } | null;
}
export interface EmployeeDetail extends Meta {
  employee: { id: string; name: string };
  summary: SummaryRow;
  days: DetailDayRow[];
  marks: Array<{ date: string; type: string; minutes: number; runningCount: number }>;
  deductions: Array<{ date: string | null; kind: string; days: number; reason: string }>;
}

export interface LateEarlyReport extends Meta {
  rows: Array<{ employeeId: string; name: string; date: string; type: string; expectedTime: string | null; actualTime: string | null; minutes: number; runningCount: number }>;
  totals: Array<{ employeeId: string; name: string; lateMarks: number; earlyMarks: number; totalMarks: number; veryLateDays: number; penaltyDays: number }>;
}

export interface LeaveRegister {
  from: string; to: string;
  rows: Array<{ id: string; employeeName: string; fromDate: string; toDate: string; dayPart: string; category: string; reason: string; status: string; approverName: string | null; decisionComment: string | null }>;
}

export interface CorrectionRegister {
  from: string; to: string;
  rows: Array<{ id: string; employeeName: string; date: string; type: string; reason: string; status: string; originalIn: string | null; originalOut: string | null; proposedIn: string | null; proposedOut: string | null; approvedIn: string | null; approvedOut: string | null; approverName: string | null; decisionComment: string | null }>;
}

export interface RejectedPunches {
  month: string;
  rows: Array<{ id: string; employeeName: string; at: string; failedCheck: string; reason: string; ip: string | null; distanceM: number | null; accuracyM: number | null }>;
}
