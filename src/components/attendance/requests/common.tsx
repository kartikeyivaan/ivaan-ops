"use client";

import { AlertCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";

/** Fetch JSON and throw an Error carrying the backend message. */
export async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: init?.body ? { "Content-Type": "application/json", ...(init.headers ?? {}) } : init?.headers,
    cache: "no-store",
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const msg =
      (data && typeof data === "object" && "message" in data && typeof data.message === "string" && data.message) ||
      `Request failed (${res.status}).`;
    throw new Error(msg);
  }
  return data as T;
}

export function errMsg(e: unknown) {
  return e instanceof Error ? e.message : "Something went wrong.";
}

export function ErrorBanner({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div role="alert" className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <span>{message}</span>
    </div>
  );
}

export function istToday(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

/** "YYYY-MM-DD" from an ISO string or date. */
export function dateOnly(v: string): string {
  return v.slice(0, 10);
}

export function fmtDate(v: string | null | undefined): string {
  if (!v) return "--";
  const [y, m, d] = dateOnly(v).split("-").map(Number);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${String(d).padStart(2, "0")} ${months[m - 1]} ${y}`;
}

export function fmtIstTime(v: string | null | undefined): string {
  if (!v) return "--";
  if (/^\d{1,2}:\d{2}$/.test(v)) return v;
  return new Date(v).toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" });
}

export function fmtIstDateTime(v: string | null | undefined): string {
  if (!v) return "--";
  return new Date(v).toLocaleString("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const CORRECTION_TYPES: Record<string, string> = {
  MISSING_IN: "Missing IN punch",
  MISSING_OUT: "Missing OUT punch",
  WRONG_IN_TIME: "Wrong IN time",
  WRONG_OUT_TIME: "Wrong OUT time",
  FORGOT_TO_PUNCH: "Forgot to punch",
  WORKED_OUTSIDE_OFFICE: "Worked outside office",
};

export const LEAVE_CATEGORIES: Record<string, string> = {
  PERSONAL: "Personal",
  MEDICAL: "Medical",
  FAMILY: "Family",
  OTHER: "Other",
};

export const DAY_PARTS: Record<string, string> = {
  FULL_DAY: "Full day",
  FIRST_HALF: "First half",
  SECOND_HALF: "Second half",
};

const STATUS_VARIANT: Record<string, "default" | "success" | "warning" | "danger"> = {
  PENDING: "warning",
  APPROVED: "success",
  REJECTED: "danger",
  WITHDRAWN: "default",
  CANCELLED: "default",
};

/** Status is always shown as text; colour is secondary. */
export function RequestStatusBadge({ status }: { status: string }) {
  const label = status.charAt(0) + status.slice(1).toLowerCase();
  return <Badge variant={STATUS_VARIANT[status] ?? "default"}>{label}</Badge>;
}

export function ProvisionalBadge({ provisional }: { provisional: boolean }) {
  return provisional ? (
    <Badge variant="warning" title="The month is still open, so these figures can change until it is finalized.">
      Provisional
    </Badge>
  ) : (
    <Badge variant="success">Finalized</Badge>
  );
}

export const selectClass =
  "flex h-10 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 max-md:min-h-11 max-md:text-base";

export const textareaClass =
  "flex w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 max-md:text-base";

export function monthOf(date: string) {
  return date.slice(0, 7);
}

/** Download a blob from a URL, throwing the backend message on failure. */
export async function downloadFile(url: string, fallbackName: string) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.message ?? `Export failed (${res.status}).`);
  }
  const cd = res.headers.get("Content-Disposition") ?? "";
  const name = /filename="?([^";]+)"?/.exec(cd)?.[1] ?? fallbackName;
  const blob = await res.blob();
  saveBlob(blob, name);
}

export function saveBlob(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export function csvFromRows(headers: string[], rows: (string | number | null | undefined)[][]) {
  const esc = (v: string | number | null | undefined) => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers, ...rows].map((r) => r.map(esc).join(",")).join("\r\n");
}
