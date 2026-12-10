"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorBanner, apiJson, errMsg } from "@/components/attendance/requests/common";

/** Approve/reject controls. Reject requires a comment; backend errors (such as already decided) show inline. */
export function DecisionControls({ url, onDone }: { url: string; onDone: () => void }) {
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState<"APPROVE" | "REJECT" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);

  async function decide(decision: "APPROVE" | "REJECT") {
    setError(null);
    if (decision === "REJECT" && !comment.trim()) {
      setError("A comment is required to reject.");
      return;
    }
    setBusy(decision);
    try {
      await apiJson(url, { method: "POST", body: JSON.stringify({ decision, comment: comment.trim() || null }) });
      onDone();
    } catch (e) {
      const m = errMsg(e);
      setError(m);
      if (/already|closed|decided|not pending/i.test(m)) setStale(true);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-2">
      <Input aria-label="Decision comment" placeholder="Comment (required to reject)" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000} />
      <ErrorBanner message={error} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy !== null || stale} onClick={() => decide("APPROVE")}>
          {busy === "APPROVE" && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}Approve
        </Button>
        <Button size="sm" variant="destructive" disabled={busy !== null || stale} onClick={() => decide("REJECT")}>
          {busy === "REJECT" && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}Reject
        </Button>
        {stale && <Button size="sm" variant="outline" onClick={onDone}>Refresh list</Button>}
      </div>
    </div>
  );
}
