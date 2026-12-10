"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, LogIn, LogOut, MapPin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { QrScanner } from "@/components/attendance/qr-scanner";
import { SelfView } from "@/components/attendance/self-view";
import { PunchResult, formatIst, type PunchOutcome } from "@/components/attendance/punch-result";

type Me = {
  enrolled: boolean;
  qrRequired: boolean;
  date: string;
  monthFinalized?: boolean;
  employee: { name: string; allowEitherCheck?: boolean } | null;
  today: {
    inAt: string | null;
    outAt: string | null;
    workedMinutes: number | null;
    incomplete: boolean;
    nextType: "IN" | "OUT" | null;
    canPunch: boolean;
    reason: string | null;
  } | null;
};

/** Null when no position was read; only sent for employees allowed to punch on office Wi-Fi alone. */
type Coords = { lat: number; lng: number; accuracy: number } | null;
type Stage = "idle" | "locating" | "scanning" | "sending";

function getPosition(): Promise<Coords> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(Object.assign(new Error("unsupported"), { code: 0 }));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
      (e) => reject(e),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
    );
  });
}

function geoMessage(e: unknown) {
  const code = (e as { code?: number })?.code;
  if (code === 1) return "Location permission was denied. Allow location access for this site in your browser settings, then try again.";
  if (code === 3) return "Could not get your location in time. Move near a window or open sky and try again.";
  if (code === 0) return "This device or browser does not support location.";
  return "Could not read your location. Turn on GPS and try again.";
}

/**
 * Ask for location access as soon as the punch screen opens, so the browser prompt
 * does not first appear in the middle of a punch. The position read here is discarded.
 * Returns true while access is blocked: browsers do not prompt again after a denial.
 */
function useLocationPermission(enabled: boolean) {
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    if (!enabled || !navigator.geolocation) return;
    let alive = true;
    let status: PermissionStatus | null = null;
    const prompt = () =>
      navigator.geolocation.getCurrentPosition(
        () => alive && setBlocked(false),
        (e) => alive && e.code === 1 && setBlocked(true),
      );

    async function check() {
      try {
        status = await navigator.permissions.query({ name: "geolocation" });
      } catch {
        prompt(); // No Permissions API: asking directly still shows the prompt.
        return;
      }
      if (!alive) return;
      const apply = () => setBlocked(status?.state === "denied");
      status.onchange = apply;
      apply();
      if (status.state === "prompt") prompt();
    }
    void check();

    return () => {
      alive = false;
      if (status) status.onchange = null;
    };
  }, [enabled]);

  return blocked;
}

function formatWorked(min: number | null) {
  if (min == null) return "--";
  return `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, "0")}m`;
}

export function PunchPanel() {
  const [me, setMe] = useState<Me | null>(null);
  const [loadError, setLoadError] = useState("");
  const [stage, setStage] = useState<Stage>("idle");
  const [coords, setCoords] = useState<Coords>(null);
  const [outcome, setOutcome] = useState<PunchOutcome | null>(null);
  const locationBlocked = useLocationPermission(Boolean(me?.enrolled));

  const loadMe = useCallback(async () => {
    try {
      const res = await fetch("/api/attendance/me", { cache: "no-store" });
      if (!res.ok) throw new Error();
      setMe(await res.json());
      setLoadError("");
    } catch {
      setLoadError("Could not load your attendance. Check your connection and retry.");
    }
  }, []);

  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  async function submit(c: Coords, qrToken: string | null) {
    setStage("sending");
    try {
      const res = await fetch("/api/attendance/punch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lat: c?.lat, lng: c?.lng, accuracy: c?.accuracy, qrToken }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.status === 201) {
        setOutcome({ ok: true, type: body.type, at: body.at });
      } else {
        setOutcome({
          ok: false,
          message: body?.message ?? "The punch could not be recorded.",
          failedCheck: body?.failedCheck ?? null,
          code: body?.code,
        });
      }
    } catch {
      setOutcome({ ok: false, message: "Network problem. The punch was not recorded; try again." });
    } finally {
      setStage("idle");
      setCoords(null);
      void loadMe();
    }
  }

  async function onPunch() {
    if (!me) return;
    setOutcome(null);
    setStage("locating");
    let c: Coords = null;
    try {
      c = await getPosition();
    } catch (e) {
      // With the exception, carry on and let the server check the office network.
      if (!me.employee?.allowEitherCheck) {
        setOutcome({ ok: false, message: geoMessage(e), failedCheck: "GPS" });
        setStage("idle");
        return;
      }
    }
    if (me.qrRequired) {
      setCoords(c);
      setStage("scanning");
    } else {
      await submit(c, null);
    }
  }

  const today = me?.today ?? null;
  const next = today?.nextType ?? null;
  const busy = stage !== "idle";

  return (
    <div className="mx-auto w-full max-w-md space-y-4">
      <h1 className="text-xl font-semibold text-slate-900">Attendance</h1>

      {loadError && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          {loadError}{" "}
          <button type="button" className="font-medium underline" onClick={() => void loadMe()}>
            Retry
          </button>
        </div>
      )}
      {!me && !loadError && <p className="text-sm text-slate-500">Loading…</p>}

      {me && !me.enrolled && (
        <Card className="p-4 text-sm text-slate-700">
          <p className="font-semibold text-slate-900">Not enrolled</p>
          <p className="mt-1">Attendance is not set up for your account. Contact HR to be added.</p>
        </Card>
      )}

      {me?.enrolled && today && (
        <>
          <Card className="space-y-3 p-4">
            <div className="flex items-baseline justify-between">
              <p className="text-sm font-medium text-slate-600">Today, {me.date}</p>
              {today.incomplete ? (
                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">
                  Incomplete
                </span>
              ) : today.outAt ? (
                <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-900">
                  Day complete
                </span>
              ) : (
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">
                  Not punched
                </span>
              )}
            </div>
            <dl className="grid grid-cols-3 gap-2 text-center">
              <div>
                <dt className="text-xs text-slate-500">IN</dt>
                <dd className="text-lg font-semibold text-slate-900">{formatIst(today.inAt)}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">OUT</dt>
                <dd className="text-lg font-semibold text-slate-900">{formatIst(today.outAt)}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Worked</dt>
                <dd className="text-lg font-semibold text-slate-900">{formatWorked(today.workedMinutes)}</dd>
              </div>
            </dl>
            {today.incomplete && (
              <p className="text-xs text-amber-800">
                No OUT yet. If you forgot to punch OUT, raise a correction request, otherwise the day counts as absent
                at month close.
              </p>
            )}
          </Card>

          {locationBlocked && !me.employee?.allowEitherCheck && (
            <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              Location access is blocked, so you cannot punch. Tap the lock or settings icon next to the address bar, set
              Location to Allow, then reload this page.
            </div>
          )}

          {stage === "scanning" ? (
            <Card className="p-4">
              <QrScanner
                onScan={(token) => void submit(coords, token)}
                onCancel={() => {
                  setStage("idle");
                  setCoords(null);
                }}
              />
            </Card>
          ) : (
            <>
              <Button
                type="button"
                className={`h-24 w-full text-xl font-semibold ${next === "OUT" ? "bg-slate-800 hover:bg-slate-900" : ""}`}
                disabled={busy || !today.canPunch || !next}
                onClick={() => void onPunch()}
              >
                {stage === "locating" ? (
                  <>
                    <Loader2 className="h-6 w-6 animate-spin" aria-hidden /> Getting location…
                  </>
                ) : stage === "sending" ? (
                  <>
                    <Loader2 className="h-6 w-6 animate-spin" aria-hidden /> Recording…
                  </>
                ) : next === "OUT" ? (
                  <>
                    <LogOut className="h-6 w-6" aria-hidden /> Punch OUT
                  </>
                ) : (
                  <>
                    <LogIn className="h-6 w-6" aria-hidden /> Punch IN
                  </>
                )}
              </Button>
              {!today.canPunch && today.reason && (
                <p className="text-center text-sm text-slate-600">
                  {me.monthFinalized ? "This month is closed. Punching is not available." : today.reason}
                </p>
              )}
              {today.canPunch && me.qrRequired && (
                <p className="text-center text-xs text-slate-500">You will scan the office QR after tapping.</p>
              )}
            </>
          )}

          {outcome && <PunchResult outcome={outcome} />}

          <p className="flex items-start gap-2 text-xs text-slate-500">
            <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            Punching needs your location. It is saved only when you punch, and is visible to you, your manager and admins.
          </p>
        </>
      )}

      <section id="attendance-self-view" aria-label="My attendance">
        <SelfView />
      </section>
    </div>
  );
}
