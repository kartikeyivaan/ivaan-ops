"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

export type EntryStatus = "PRESENT" | "LEAVE" | "ABSENT";
export type DayPart = "FULL_DAY" | "FIRST_HALF" | "SECOND_HALF";
/** UI status choice: one select covers status and day part. */
export type StatusChoice = "" | "PRESENT" | "LEAVE_FULL" | "LEAVE_FIRST" | "LEAVE_SECOND" | "ABSENT";

export const STATUS_OPTIONS: Array<{ value: StatusChoice; label: string }> = [
  { value: "PRESENT", label: "Present" },
  { value: "LEAVE_FULL", label: "Leave (full day)" },
  { value: "LEAVE_FIRST", label: "Leave (first half)" },
  { value: "LEAVE_SECOND", label: "Leave (second half)" },
  { value: "ABSENT", label: "Absent" },
];

export function choiceToApi(choice: StatusChoice): { status: EntryStatus; dayPart?: DayPart } | null {
  switch (choice) {
    case "PRESENT":
      return { status: "PRESENT" };
    case "ABSENT":
      return { status: "ABSENT" };
    case "LEAVE_FULL":
      return { status: "LEAVE", dayPart: "FULL_DAY" };
    case "LEAVE_FIRST":
      return { status: "LEAVE", dayPart: "FIRST_HALF" };
    case "LEAVE_SECOND":
      return { status: "LEAVE", dayPart: "SECOND_HALF" };
    default:
      return null;
  }
}

export function apiToChoice(status: EntryStatus, dayPart: DayPart): StatusChoice {
  if (status === "PRESENT") return "PRESENT";
  if (status === "ABSENT") return "ABSENT";
  if (dayPart === "FIRST_HALF") return "LEAVE_FIRST";
  if (dayPart === "SECOND_HALF") return "LEAVE_SECOND";
  return "LEAVE_FULL";
}

export interface DayCell {
  date: string;
  state: "WEEKLY_OFF" | "HOLIDAY" | "ENTERED" | "NOT_ENTERED";
  editable: boolean;
  holidayName?: string;
  entry?: {
    id: string;
    status: EntryStatus;
    dayPart: DayPart;
    inTime: string | null;
    outTime: string | null;
    reason: string | null;
    enteredById: string;
  };
}

export interface ApiError {
  code?: string;
  message: string;
  details?: unknown;
  status: number;
}

export async function apiFetch<T>(
  url: string,
  init?: { method?: string; body?: unknown },
): Promise<{ ok: true; data: T } | { ok: false; error: ApiError }> {
  try {
    const res = await fetch(url, {
      method: init?.method ?? "GET",
      headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      return {
        ok: false,
        error: {
          code: json?.code,
          message: json?.message ?? `Request failed (${res.status}).`,
          details: json?.details,
          status: res.status,
        },
      };
    }
    return { ok: true, data: json as T };
  } catch {
    return { ok: false, error: { message: "Network error. Please try again.", status: 0 } };
  }
}

/** Today's date in IST as YYYY-MM-DD. */
export function istToday(): string {
  return new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export function weekdayOf(date: string): string {
  return WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
}

export interface Rules {
  lateGraceMinutes: number;
  earlyGraceMinutes: number;
  veryLateLimitMinutes: number;
  correctionWindowDays: number;
}
export const DEFAULT_RULES: Rules = {
  lateGraceMinutes: 5,
  earlyGraceMinutes: 0,
  veryLateLimitMinutes: 60,
  correctionWindowDays: 7,
};

/** Loads attendance rules (HR and Super Admin can read); falls back to PRD defaults. */
export function useRules(): Rules {
  const [rules, setRules] = React.useState<Rules>(DEFAULT_RULES);
  React.useEffect(() => {
    let alive = true;
    apiFetch<{ settings?: Partial<Rules> }>("/api/attendance/settings").then((r) => {
      if (!alive || !r.ok || !r.data.settings) return;
      const s = r.data.settings;
      setRules({
        lateGraceMinutes: s.lateGraceMinutes ?? DEFAULT_RULES.lateGraceMinutes,
        earlyGraceMinutes: s.earlyGraceMinutes ?? DEFAULT_RULES.earlyGraceMinutes,
        veryLateLimitMinutes: s.veryLateLimitMinutes ?? DEFAULT_RULES.veryLateLimitMinutes,
        correctionWindowDays: s.correctionWindowDays ?? DEFAULT_RULES.correctionWindowDays,
      });
    });
    return () => {
      alive = false;
    };
  }, []);
  return rules;
}

export interface Remarks {
  late: number;
  veryLate: number;
  early: number;
}

/** Live late / very-late / early minutes from the employee's shift. */
export function computeRemarks(
  inTime: string,
  outTime: string,
  shiftStart: string | undefined,
  shiftEnd: string | undefined,
  rules: Rules,
): Remarks {
  const out: Remarks = { late: 0, veryLate: 0, early: 0 };
  if (shiftStart && /^\d{2}:\d{2}$/.test(inTime)) {
    const lateBy = toMinutes(inTime) - toMinutes(shiftStart);
    if (lateBy > rules.veryLateLimitMinutes) out.veryLate = lateBy;
    else if (lateBy > rules.lateGraceMinutes) out.late = lateBy;
  }
  if (shiftEnd && /^\d{2}:\d{2}$/.test(outTime)) {
    const earlyBy = toMinutes(shiftEnd) - toMinutes(outTime);
    if (earlyBy > rules.earlyGraceMinutes) out.early = earlyBy;
  }
  return out;
}

export function RemarkBadges({ remarks }: { remarks: Remarks }) {
  if (!remarks.late && !remarks.veryLate && !remarks.early) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {remarks.late > 0 && (
        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
          Late {remarks.late}m
        </span>
      )}
      {remarks.veryLate > 0 && (
        <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-800">
          Very late {remarks.veryLate}m
        </span>
      )}
      {remarks.early > 0 && (
        <span className="rounded-full bg-orange-100 px-2 py-0.5 text-xs font-medium text-orange-800">
          Early {remarks.early}m
        </span>
      )}
    </div>
  );
}

export const selectClass =
  "flex h-10 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-11 max-md:text-base";

export function InlineError({ message, className }: { message: string | null; className?: string }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className={cn("rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700", className)}
    >
      {message}
    </div>
  );
}

export function InlineNotice({ message, className }: { message: string | null; className?: string }) {
  if (!message) return null;
  return (
    <div
      className={cn(
        "rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800",
        className,
      )}
    >
      {message}
    </div>
  );
}

export function formatDate(date: string): string {
  const [y, m, d] = date.split("-");
  return `${d}/${m}/${y}`;
}

export function errorWithDetails(error: ApiError): string {
  const d = error.details as { employeeId?: string; date?: string } | undefined;
  return d?.date ? `${error.message} (${formatDate(d.date)})` : error.message;
}
