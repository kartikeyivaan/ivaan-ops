import { cn } from "@/lib/utils";

const TONE: Record<string, string> = {
  P: "bg-emerald-100 text-emerald-800",
  H: "bg-amber-100 text-amber-800",
  L: "bg-blue-100 text-blue-800",
  HOL: "bg-purple-100 text-purple-800",
  WO: "bg-slate-200 text-slate-700",
  A: "bg-red-100 text-red-800",
  I: "bg-orange-100 text-orange-800",
  NE: "bg-slate-100 text-slate-600 border border-dashed border-slate-300",
  UP: "bg-sky-50 text-sky-700 border border-dashed border-sky-200",
  "-": "bg-slate-50 text-slate-400",
};

export function statusTone(code: string) {
  return TONE[code] ?? TONE["-"];
}

/** Status text with colour; the text is the primary signal. */
export function StatusChip({ label, code, manual }: { label: string; code?: string; manual?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium", statusTone(code ?? ""), !code && "bg-slate-100 text-slate-800")}>
      {label}
      {manual && <span className="rounded bg-white/70 px-1 text-[10px] font-semibold" title="Manual log">M</span>}
    </span>
  );
}
