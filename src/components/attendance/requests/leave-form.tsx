"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  DAY_PARTS,
  ErrorBanner,
  LEAVE_CATEGORIES,
  apiJson,
  errMsg,
  selectClass,
  textareaClass,
} from "./common";

export function LeaveForm({ initialDate, onCreated }: { initialDate: string; onCreated: () => void }) {
  const [fromDate, setFromDate] = useState(initialDate);
  const [toDate, setToDate] = useState(initialDate);
  const [dayPart, setDayPart] = useState("FULL_DAY");
  const [category, setCategory] = useState("PERSONAL");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (reason.trim().length < 10) {
      setError("Reason must be at least 10 characters.");
      return;
    }
    if (toDate < fromDate) {
      setError("The end date cannot be before the start date.");
      return;
    }
    setBusy(true);
    try {
      await apiJson("/api/attendance/leaves", {
        method: "POST",
        body: JSON.stringify({ fromDate, toDate, dayPart, category, reason: reason.trim() }),
      });
      setReason("");
      onCreated();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <ErrorBanner message={error} />
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="lv-from">From</Label>
          <Input
            id="lv-from"
            type="date"
            required
            value={fromDate}
            onChange={(e) => {
              setFromDate(e.target.value);
              if (toDate < e.target.value) setToDate(e.target.value);
            }}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="lv-to">To</Label>
          <Input id="lv-to" type="date" required min={fromDate} value={toDate} onChange={(e) => setToDate(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="lv-part">Day part</Label>
          <select id="lv-part" className={selectClass} value={dayPart} onChange={(e) => setDayPart(e.target.value)}>
            {Object.entries(DAY_PARTS).map(([v, l]) => (
              <option key={v} value={v}>{l}</option>
            ))}
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="lv-cat">Category</Label>
          <select id="lv-cat" className={selectClass} value={category} onChange={(e) => setCategory(e.target.value)}>
            {Object.entries(LEAVE_CATEGORIES).map(([v, l]) => (
              <option key={v} value={v}>{l}</option>
            ))}
          </select>
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="lv-reason">Reason (at least 10 characters)</Label>
        <textarea id="lv-reason" rows={3} required className={textareaClass} value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      <Button type="submit" disabled={busy}>
        {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
        Submit leave request
      </Button>
    </form>
  );
}
