"use client";

import { useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorBanner, downloadFile, errMsg } from "@/components/attendance/requests/common";

/** Server export (CSV and Excel) for monthly, daily and employee reports. */
export function ServerExport({ report, month, employeeId }: { report: "monthly" | "daily" | "employee"; month: string; employeeId?: string }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(format: "csv" | "xlsx") {
    setBusy(format);
    setError(null);
    try {
      const q = new URLSearchParams({ report, format, month });
      if (employeeId) q.set("employeeId", employeeId);
      await downloadFile(`/api/attendance/reports/export?${q}`, `attendance-${report}-${month}.${format}`);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        {(["csv", "xlsx"] as const).map((f) => (
          <Button key={f} size="sm" variant="outline" disabled={busy !== null} onClick={() => run(f)}>
            {busy === f ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Download className="h-3.5 w-3.5" aria-hidden />}
            {f === "csv" ? "CSV" : "Excel"}
          </Button>
        ))}
      </div>
      <ErrorBanner message={error} />
    </div>
  );
}
