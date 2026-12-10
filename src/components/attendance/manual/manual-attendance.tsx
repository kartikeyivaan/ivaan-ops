"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { DailySheet } from "./daily-sheet";
import { MonthGrid } from "./month-grid";
import { MonthLock } from "./month-lock";
import { SelfManualLog } from "./self-manual-log";

type Tab = "daily" | "grid" | "lock";

const TABS: Array<{ value: Tab; label: string }> = [
  { value: "daily", label: "Daily sheet" },
  { value: "grid", label: "Month grid" },
  { value: "lock", label: "Month lock" },
];

export function ManualAttendance({ canFinalize }: { canFinalize: boolean }) {
  const [tab, setTab] = React.useState<Tab>("daily");
  const [date, setDate] = React.useState<string | undefined>(undefined);
  const [month, setMonth] = React.useState<string | undefined>(undefined);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">Manual attendance</h1>
        <p className="text-sm text-slate-500">
          Enter attendance for employees without an IvaanOps login, review the month, and lock it.
        </p>
      </div>

      <div role="tablist" className="inline-flex max-w-full overflow-x-auto rounded-md bg-slate-100 p-1">
        {TABS.map((t) => (
          <button
            key={t.value}
            type="button"
            role="tab"
            aria-selected={tab === t.value}
            onClick={() => setTab(t.value)}
            className={cn(
              "whitespace-nowrap rounded-sm px-3 py-1.5 text-sm font-medium transition-all max-md:min-h-11",
              tab === t.value ? "bg-white text-slate-900 shadow-sm" : "text-slate-600",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "daily" && (
        <div className="space-y-4">
          <DailySheet
            initialDate={date}
            onOpenMonth={(m) => {
              setMonth(m);
              setTab("lock");
            }}
          />
          <SelfManualLog />
        </div>
      )}
      {tab === "grid" && <MonthGrid initialMonth={month} />}
      {tab === "lock" && (
        <MonthLock
          canFinalize={canFinalize}
          onFixDate={(d) => {
            setDate(d);
            setTab("daily");
          }}
        />
      )}
    </div>
  );
}
