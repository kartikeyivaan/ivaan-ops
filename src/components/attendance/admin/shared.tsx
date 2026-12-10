"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/modal";

export async function apiJson<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: init?.body ? { "Content-Type": "application/json", ...(init.headers ?? {}) } : init?.headers,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const details = data?.details?.fieldErrors
      ? Object.entries(data.details.fieldErrors as Record<string, string[]>)
          .map(([k, v]) => `${k}: ${v.join(", ")}`)
          .join("; ")
      : "";
    const base = data?.message ?? `Request failed (${res.status})`;
    throw new Error(details ? `${base} ${details}` : base);
  }
  return data as T;
}

export function errMsg(e: unknown) {
  return e instanceof Error ? e.message : "Something went wrong.";
}

export function ErrorText({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
      {message}
    </p>
  );
}

export function OkText({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="status" className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
      {message}
    </p>
  );
}

export const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function WeeklyOffPicker({
  value,
  onChange,
  disabled,
}: {
  value: number[];
  onChange: (v: number[]) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {DAY_NAMES.map((d, i) => (
        <label
          key={d}
          className="flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
        >
          <input
            type="checkbox"
            disabled={disabled}
            checked={value.includes(i)}
            onChange={(e) =>
              onChange(e.target.checked ? [...value, i].sort() : value.filter((x) => x !== i))
            }
          />
          {d}
        </label>
      ))}
    </div>
  );
}

export function ConfirmDialog({
  title,
  description,
  confirmLabel,
  destructive,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  title: string;
  description: React.ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  busy?: boolean;
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal size="sm" onClose={onCancel}>
      <ModalHeader title={title} onClose={onCancel} />
      <ModalBody className="space-y-3 text-sm text-slate-700">
        <div>{description}</div>
        <ErrorText message={error ?? null} />
      </ModalBody>
      <ModalFooter className="justify-end py-3">
        <Button variant="outline" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button variant={destructive ? "destructive" : "default"} onClick={onConfirm} disabled={busy}>
          {busy ? "Working..." : confirmLabel}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

export const fieldLabel = "mb-1 block text-sm font-medium text-slate-700";
export const selectClass =
  "flex h-10 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-50";

export type AttUser = {
  id: string;
  name: string;
  email: string;
  status: string;
  isDemo?: boolean;
  roles?: Array<{ name: string }>;
};
export type AttEmployee = {
  id: string;
  userId: string | null;
  mode: "SELF" | "MANUAL";
  name: string;
  employeeCode: string | null;
  mobile: string | null;
  designation: string | null;
  reportsToId: string | null;
  joinDate: string;
  exitDate: string | null;
  selfPunchFrom: string | null;
  isActive: boolean;
  shiftStart: string;
  shiftEnd: string;
  weeklyOffDays: number[];
  allowEitherCheck: boolean;
};
