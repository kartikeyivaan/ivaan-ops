"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ErrorBanner, CORRECTION_TYPES, apiJson, errMsg, selectClass, textareaClass } from "./common";

export function CorrectionForm({
  initialDate,
  onCreated,
}: {
  initialDate: string;
  onCreated: () => void;
}) {
  const [date, setDate] = useState(initialDate);
  const [type, setType] = useState("MISSING_OUT");
  const [proposedIn, setProposedIn] = useState("");
  const [proposedOut, setProposedOut] = useState("");
  const [reason, setReason] = useState("");
  const [attachmentUrl, setAttachmentUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (reason.trim().length < 10) {
      setError("Reason must be at least 10 characters.");
      return;
    }
    setBusy(true);
    try {
      await apiJson("/api/attendance/corrections", {
        method: "POST",
        body: JSON.stringify({
          date,
          type,
          proposedIn: proposedIn || null,
          proposedOut: proposedOut || null,
          reason: reason.trim(),
          attachmentUrl: attachmentUrl.trim() || null,
        }),
      });
      setReason("");
      setProposedIn("");
      setProposedOut("");
      setAttachmentUrl("");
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
          <Label htmlFor="corr-date">Date</Label>
          <Input id="corr-date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="corr-type">Type</Label>
          <select id="corr-type" className={selectClass} value={type} onChange={(e) => setType(e.target.value)}>
            {Object.entries(CORRECTION_TYPES).map(([v, l]) => (
              <option key={v} value={v}>{l}</option>
            ))}
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="corr-in">Proposed IN time (IST)</Label>
          <Input id="corr-in" type="time" value={proposedIn} onChange={(e) => setProposedIn(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="corr-out">Proposed OUT time (IST)</Label>
          <Input id="corr-out" type="time" value={proposedOut} onChange={(e) => setProposedOut(e.target.value)} />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="corr-reason">Reason (at least 10 characters)</Label>
        <textarea
          id="corr-reason"
          rows={3}
          required
          className={textareaClass}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="corr-url">Attachment link (optional)</Label>
        <Input id="corr-url" type="url" placeholder="https://" value={attachmentUrl} onChange={(e) => setAttachmentUrl(e.target.value)} />
      </div>
      <Button type="submit" disabled={busy}>
        {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
        Submit correction
      </Button>
    </form>
  );
}
