"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { signOut } from "next-auth/react";

/* ------------------------------------------------------------------ */
/* Minimal dependency-free QR encoder: byte mode, ECC level L,         */
/* versions 1-4 (up to 78 bytes). Enough for the attendance token.     */
/* ------------------------------------------------------------------ */

const DATA_CODEWORDS = [0, 19, 34, 55, 80];
const EC_CODEWORDS = [0, 7, 10, 15, 20];
const ALIGN_POS = [0, 0, 18, 22, 26]; // v1 has none

const EXP = new Array<number>(512);
const LOG = new Array<number>(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();

function gfMul(a: number, b: number) {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
}

function rsRemainder(data: number[], degree: number): number[] {
  let gen = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(gen.length + 1).fill(0);
    for (let j = 0; j < gen.length; j++) {
      next[j] ^= gen[j];
      next[j + 1] ^= gfMul(gen[j], EXP[i]);
    }
    gen = next;
  }
  const rem = new Array<number>(degree).fill(0);
  for (const b of data) {
    const factor = b ^ rem.shift()!;
    rem.push(0);
    for (let i = 0; i < degree; i++) rem[i] ^= gfMul(gen[i + 1], factor);
  }
  return rem;
}

export function encodeQr(text: string): boolean[][] | null {
  const bytes = Array.from(new TextEncoder().encode(text));
  let version = 0;
  for (let v = 1; v <= 4; v++) {
    if (bytes.length <= DATA_CODEWORDS[v] - 2) {
      version = v;
      break;
    }
  }
  if (!version) return null;
  const size = 17 + 4 * version;
  const capacity = DATA_CODEWORDS[version];

  const bits: number[] = [];
  const push = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, 8);
  bytes.forEach((b) => push(b, 8));
  push(0, Math.min(4, capacity * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  for (let pad = 0xec; bits.length < capacity * 8; pad ^= 0xec ^ 0x11) push(pad, 8);

  const codewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    codewords.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  }
  const all = codewords.concat(rsRemainder(codewords, EC_CODEWORDS[version]));
  const dataBits: number[] = [];
  for (const b of all) {
    for (let i = 7; i >= 0; i--) dataBits.push((b >>> i) & 1);
  }

  const modules: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const isFn: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const setFn = (x: number, y: number, dark: boolean) => {
    modules[y][x] = dark;
    isFn[y][x] = true;
  };

  for (let i = 0; i < size; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }
  const finder = (cx: number, cy: number) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        setFn(x, y, d !== 2 && d !== 4);
      }
    }
  };
  finder(3, 3);
  finder(size - 4, 3);
  finder(3, size - 4);
  if (version >= 2) {
    const c = ALIGN_POS[version];
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        setFn(c + dx, c + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }
  }

  const drawFormat = (mask: number) => {
    const data = (1 << 3) | mask; // ECC L = 01
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const fb = ((data << 10) | rem) ^ 0x5412;
    const bit = (i: number) => ((fb >>> i) & 1) !== 0;
    for (let i = 0; i <= 5; i++) setFn(8, i, bit(i));
    setFn(8, 7, bit(6));
    setFn(8, 8, bit(7));
    setFn(7, 8, bit(8));
    for (let i = 9; i < 15; i++) setFn(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) setFn(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) setFn(8, size - 15 + i, bit(i));
    setFn(8, size - 8, true);
  };
  drawFormat(0);

  // Data placement.
  let idx = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (!isFn[y][x] && idx < dataBits.length) {
          modules[y][x] = dataBits[idx++] === 1;
        }
      }
    }
  }

  const maskFn = [
    (x: number, y: number) => (x + y) % 2 === 0,
    (_x: number, y: number) => y % 2 === 0,
    (x: number) => x % 3 === 0,
    (x: number, y: number) => (x + y) % 3 === 0,
    (x: number, y: number) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
    (x: number, y: number) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x: number, y: number) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
    (x: number, y: number) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
  ];

  const penalty = (m: boolean[][]) => {
    let p = 0;
    const lines: string[] = [];
    for (let a = 0; a < size; a++) {
      let row = "";
      let col = "";
      for (let b = 0; b < size; b++) {
        row += m[a][b] ? "1" : "0";
        col += m[b][a] ? "1" : "0";
      }
      lines.push(row, col);
    }
    for (const line of lines) {
      let run = 1;
      for (let i = 1; i <= line.length; i++) {
        if (i < line.length && line[i] === line[i - 1]) run++;
        else {
          if (run >= 5) p += 3 + (run - 5);
          run = 1;
        }
      }
      for (const pat of ["10111010000", "00001011101"]) {
        let at = line.indexOf(pat);
        while (at !== -1) {
          p += 40;
          at = line.indexOf(pat, at + 1);
        }
      }
    }
    let dark = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (m[y][x]) dark++;
        if (x < size - 1 && y < size - 1) {
          const v = m[y][x];
          if (v === m[y][x + 1] && v === m[y + 1][x] && v === m[y + 1][x + 1]) p += 3;
        }
      }
    }
    const total = size * size;
    p += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
    return p;
  };

  let best: boolean[][] | null = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const trial = modules.map((r) => r.slice());
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (!isFn[y][x] && maskFn[mask](x, y)) trial[y][x] = !trial[y][x];
      }
    }
    // Draw format bits for this mask onto the trial matrix.
    const data = (1 << 3) | mask;
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const fb = ((data << 10) | rem) ^ 0x5412;
    const bit = (i: number) => ((fb >>> i) & 1) !== 0;
    const set = (x: number, y: number, v: boolean) => {
      trial[y][x] = v;
    };
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6));
    set(8, 8, bit(7));
    set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
    const score = penalty(trial);
    if (score < bestScore) {
      bestScore = score;
      best = trial;
    }
  }
  return best;
}

function QrCanvas({ text, px }: { text: string; px: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const m = encodeQr(text);
    if (!canvas || !m) return;
    const quiet = 4;
    const n = m.length + quiet * 2;
    const scale = Math.max(1, Math.floor(px / n));
    canvas.width = n * scale;
    canvas.height = n * scale;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#000";
    for (let y = 0; y < m.length; y++) {
      for (let x = 0; x < m.length; x++) {
        if (m[y][x]) ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
      }
    }
  }, [text, px]);
  return (
    <canvas
      ref={ref}
      role="img"
      aria-label="Attendance QR code"
      className="h-auto w-full max-w-[min(80vw,70vh)] [image-rendering:pixelated]"
    />
  );
}

/* ------------------------------------------------------------------ */

type QrState =
  | { kind: "loading" }
  | { kind: "off"; officeName: string | null }
  | { kind: "on"; token: string; expiresAtMs: number; officeName: string | null }
  | { kind: "error"; message: string };

export function QrDisplay() {
  const [state, setState] = useState<QrState>({ kind: "loading" });
  const [now, setNow] = useState(() => Date.now());
  const fetching = useRef(false);

  const load = useCallback(async () => {
    if (fetching.current) return;
    fetching.current = true;
    try {
      const res = await fetch("/api/attendance/qr", { cache: "no-store" });
      const body = await res.json().catch(() => ({}));
      if (res.status === 401 || res.status === 403) {
        setState({ kind: "error", message: body?.message ?? "Sign in again to show the QR." });
      } else if (!res.ok) {
        setState((prev) =>
          prev.kind === "on" && prev.expiresAtMs > Date.now()
            ? prev
            : { kind: "error", message: body?.message ?? "Could not load the QR." },
        );
      } else if (body.qrRequired === false) {
        setState({ kind: "off", officeName: body.officeName ?? null });
      } else {
        setState({
          kind: "on",
          token: body.token,
          expiresAtMs: new Date(body.expiresAt).getTime(),
          officeName: body.officeName ?? null,
        });
      }
    } catch {
      setState((prev) =>
        prev.kind === "on" && prev.expiresAtMs > Date.now()
          ? prev
          : { kind: "error", message: "Network problem. Retrying…" },
      );
    } finally {
      fetching.current = false;
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(t);
  }, []);

  // Refresh ~3s before expiry (device clock skew tolerated by re-fetching often when stale).
  const expiresAtMs = state.kind === "on" ? state.expiresAtMs : 0;
  useEffect(() => {
    if (state.kind === "on") {
      if (expiresAtMs - now <= 3000) void load();
    } else if (state.kind === "off" || state.kind === "error") {
      // Poll slowly so a change of the QR switch is picked up.
      if (Math.floor(now / 1000) % 15 === 0) void load();
    }
  }, [now, state.kind, expiresAtMs, load]);

  const secondsLeft = state.kind === "on" ? Math.max(0, Math.ceil((state.expiresAtMs - now) / 1000)) : 0;
  const officeName = state.kind === "on" || state.kind === "off" ? state.officeName : null;

  return (
    <div className="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-6 overflow-auto bg-white p-6 text-center">
      <button
        type="button"
        onClick={() => signOut({ callbackUrl: "/login" })}
        className="absolute right-4 top-4 rounded-md border border-slate-200 px-3 py-1.5 text-xs text-slate-500 hover:bg-slate-50"
      >
        Sign out
      </button>
      <h1 className="text-2xl font-semibold text-slate-900 sm:text-4xl">{officeName ?? "Attendance"}</h1>

      {state.kind === "loading" && <p className="text-lg text-slate-500">Loading…</p>}

      {state.kind === "error" && (
        <p role="alert" className="max-w-md text-lg text-red-700">
          {state.message}
        </p>
      )}

      {state.kind === "off" && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-8 py-10">
          <p className="text-2xl font-semibold text-slate-800">QR not required</p>
          <p className="mt-2 text-slate-600">Punch IN and OUT from the Attendance page.</p>
        </div>
      )}

      {state.kind === "on" && (
        <>
          <QrCanvas text={state.token} px={720} />
          <div aria-live="off" className="text-xl font-medium text-slate-800 sm:text-3xl">
            Refreshes in{" "}
            <span className={secondsLeft <= 5 ? "font-bold text-amber-700" : "font-bold"}>{secondsLeft}s</span>
          </div>
          <p className="text-sm text-slate-500 sm:text-lg">Scan with the Attendance page on your phone.</p>
        </>
      )}
    </div>
  );
}
