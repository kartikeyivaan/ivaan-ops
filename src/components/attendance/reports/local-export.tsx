"use client";

import { useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorBanner, csvFromRows, errMsg, saveBlob } from "@/components/attendance/requests/common";

type Cell = string | number | null | undefined;

/** Client-side CSV and Excel export for registers without a server export endpoint. */
export function LocalExport({ name, headers, rows }: { name: string; headers: string[]; rows: Cell[][] }) {
  const [error, setError] = useState<string | null>(null);

  function csv() {
    saveBlob(new Blob(["﻿" + csvFromRows(headers, rows)], { type: "text/csv;charset=utf-8" }), `${name}.csv`);
  }

  async function xlsx() {
    setError(null);
    try {
      const XLSX = await import("xlsx");
      const ws = XLSX.utils.aoa_to_sheet([headers, ...rows.map((r) => r.map((c) => c ?? ""))]);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Report");
      const out = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
      saveBlob(new Blob([out], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `${name}.xlsx`);
    } catch (e) {
      setError(errMsg(e));
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={csv}><Download className="h-3.5 w-3.5" aria-hidden />CSV</Button>
        <Button size="sm" variant="outline" onClick={xlsx}><Download className="h-3.5 w-3.5" aria-hidden />Excel</Button>
      </div>
      <ErrorBanner message={error} />
    </div>
  );
}
