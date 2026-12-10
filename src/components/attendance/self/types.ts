export interface SelfDay {
  date: string;
  weekday: string;
  status: string;
  statusLabel: string;
  code: string;
  in: string | null;
  out: string | null;
  workedText: string;
  late: boolean;
  early: boolean;
  veryLate: boolean;
  manual: boolean;
  remark: string;
  deduction: { days: number; reason: string } | null;
}

export interface MySummaryData {
  month: string;
  provisional: boolean;
  monthState: "OPEN" | "FINALIZED";
  employee: { id: string; name: string; mode: "SELF" | "MANUAL" };
  today: {
    date: string;
    statusLabel: string;
    code?: string;
    in: string | null;
    out: string | null;
    workedText: string;
    flags: string[];
    remark: string;
  } | null;
  days: SelfDay[];
  marks: Array<{
    date: string;
    type: "LATE" | "EARLY";
    minutes: number;
    runningCount: number;
    label: string;
    triggersPenalty: boolean;
  }>;
  marksPerPenalty: number;
  deductions: Array<{ date: string | null; kind: string; days: number; reason: string }>;
  totalDeducted: number;
  payable: {
    calendarDays: number;
    paidDays: number;
    halfDayCredit: number;
    upcomingDays: number;
    totalDeductions: number;
    projectedPayableDays: number;
    provisional: boolean;
  };
}
