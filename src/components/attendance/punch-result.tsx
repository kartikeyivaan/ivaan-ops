import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { cn } from "@/lib/utils";

export type PunchOutcome =
  | { ok: true; type: "IN" | "OUT"; at: string }
  | { ok: false; message: string; failedCheck?: "IP" | "GPS" | "QR" | "RULE" | null; code?: string };

export function formatIst(iso: string | null | undefined) {
  if (!iso) return "--";
  return new Date(iso).toLocaleTimeString("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

const CHECK_LABEL: Record<string, string> = {
  IP: "Network check failed",
  GPS: "Location check failed",
  QR: "QR check failed",
  RULE: "Punch not allowed",
};

export function PunchResult({ outcome }: { outcome: PunchOutcome }) {
  if (outcome.ok) {
    return (
      <div role="status" className="flex items-start gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-emerald-900">
        <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
        <div>
          <p className="font-semibold">Success: Punch {outcome.type} recorded</p>
          <p className="text-sm">Recorded at {formatIst(outcome.at)} IST</p>
        </div>
      </div>
    );
  }
  const title = outcome.failedCheck ? CHECK_LABEL[outcome.failedCheck] : "Punch not recorded";
  return (
    <div role="alert" className={cn("flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-red-900")}>
      <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
      <div>
        <p className="font-semibold">Rejected: {title}</p>
        <p className="text-sm">{outcome.message}</p>
      </div>
    </div>
  );
}
