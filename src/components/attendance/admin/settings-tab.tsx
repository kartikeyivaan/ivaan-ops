"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ErrorText, OkText, apiJson, errMsg, fieldLabel } from "./shared";

type Loc = {
  name: string;
  latitude: number;
  longitude: number;
  radiusM: number;
  maxAccuracyM: number;
  allowedIps: string[];
} | null;

type Settings = {
  defaultShiftStart: string;
  defaultShiftEnd: string;
  lateGraceMinutes: number;
  earlyGraceMinutes: number;
  veryLateLimitMinutes: number;
  marksPerPenalty: number;
  penaltyDays: number;
  absenceCostDays: number;
  correctionWindowDays: number;
  leaveBackdateWindowDays: number;
};

const RULES: { key: keyof Settings; label: string; hint?: string; step?: string }[] = [
  { key: "lateGraceMinutes", label: "Late grace (minutes)", hint: "IN after shift start + grace is Late." },
  { key: "earlyGraceMinutes", label: "Early-out grace (minutes)", hint: "OUT before shift end - grace is Early." },
  { key: "veryLateLimitMinutes", label: "Very-late limit (minutes)", hint: "IN later than this makes the day a Half Day." },
  { key: "marksPerPenalty", label: "Late / early marks per penalty" },
  { key: "penaltyDays", label: "Penalty size (days)", step: "0.25" },
  {
    key: "absenceCostDays",
    label: "Unapproved absence cost (days)",
    hint: "A half day costs half of this value.",
    step: "0.25",
  },
  { key: "correctionWindowDays", label: "Correction window (days)" },
  { key: "leaveBackdateWindowDays", label: "Leave back-dating window (days)" },
];

export function SettingsTab({ isSuperAdmin }: { isSuperAdmin: boolean }) {
  const [canEdit, setCanEdit] = React.useState(isSuperAdmin);
  const [loc, setLoc] = React.useState({
    name: "",
    latitude: "",
    longitude: "",
    radiusM: "100",
    maxAccuracyM: "100",
    ips: "",
  });
  const [rules, setRules] = React.useState<Record<string, string>>({});
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [ok, setOk] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [geoBusy, setGeoBusy] = React.useState(false);
  const [detectedIp, setDetectedIp] = React.useState<string | null>(null);

  React.useEffect(() => {
    apiJson<{ settings: Settings; location: Loc; canEdit: boolean; detectedIp: string | null }>("/api/attendance/settings")
      .then((d) => {
        setCanEdit(d.canEdit);
        setDetectedIp(d.detectedIp);
        if (d.location) {
          setLoc({
            name: d.location.name,
            latitude: String(d.location.latitude),
            longitude: String(d.location.longitude),
            radiusM: String(d.location.radiusM),
            maxAccuracyM: String(d.location.maxAccuracyM),
            ips: d.location.allowedIps.join("\n"),
          });
        }
        const r: Record<string, string> = {};
        for (const k of RULES) r[k.key] = String(d.settings[k.key]);
        setRules(r);
      })
      .catch((e) => setError(errMsg(e)))
      .finally(() => setLoading(false));
  }, []);

  function useMyLocation() {
    setError(null);
    if (!navigator.geolocation) {
      setError("This browser does not support location.");
      return;
    }
    setGeoBusy(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLoc((l) => ({
          ...l,
          latitude: pos.coords.latitude.toFixed(6),
          longitude: pos.coords.longitude.toFixed(6),
        }));
        setGeoBusy(false);
      },
      (err) => {
        setError(`Could not read your location: ${err.message}`);
        setGeoBusy(false);
      },
      { enableHighAccuracy: true, timeout: 15000 },
    );
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setOk(null);
    try {
      const settings: Record<string, number> = {};
      for (const k of RULES) settings[k.key] = Number(rules[k.key]);
      const body: Record<string, unknown> = { settings };
      if (loc.name.trim() || loc.latitude || loc.longitude) {
        body.location = {
          name: loc.name.trim(),
          latitude: Number(loc.latitude),
          longitude: Number(loc.longitude),
          radiusM: Number(loc.radiusM),
          maxAccuracyM: Number(loc.maxAccuracyM),
          allowedIps: loc.ips
            .split(/[\n,]+/)
            .map((s) => s.trim())
            .filter(Boolean),
        };
      }
      await apiJson("/api/attendance/settings", { method: "PUT", body: JSON.stringify(body) });
      setOk("Settings saved. Changes apply from now on and never recompute a finalized month.");
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <p className="text-sm text-slate-500">Loading...</p>;
  const ro = !canEdit;

  return (
    <form onSubmit={save} className="space-y-4">
      {ro ? (
        <p className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
          Read-only. Only Super Admin can change office location and rules.
        </p>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle>Office location and network</CardTitle>
          <CardDescription>One office. Allowed IPs must be set before attendance can be used.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className={fieldLabel}>Office name</label>
              <Input disabled={ro} maxLength={120} value={loc.name} onChange={(e) => setLoc({ ...loc, name: e.target.value })} />
            </div>
            <div>
              <label className={fieldLabel}>Latitude</label>
              <Input disabled={ro} type="number" step="any" value={loc.latitude} onChange={(e) => setLoc({ ...loc, latitude: e.target.value })} />
            </div>
            <div>
              <label className={fieldLabel}>Longitude</label>
              <Input disabled={ro} type="number" step="any" value={loc.longitude} onChange={(e) => setLoc({ ...loc, longitude: e.target.value })} />
            </div>
            <div>
              <label className={fieldLabel}>Radius (metres)</label>
              <Input disabled={ro} type="number" min={10} max={5000} value={loc.radiusM} onChange={(e) => setLoc({ ...loc, radiusM: e.target.value })} />
            </div>
            <div>
              <label className={fieldLabel}>Max GPS accuracy (metres)</label>
              <Input disabled={ro} type="number" min={5} max={1000} value={loc.maxAccuracyM} onChange={(e) => setLoc({ ...loc, maxAccuracyM: e.target.value })} />
            </div>
          </div>
          {!ro ? (
            <Button type="button" variant="outline" size="sm" onClick={useMyLocation} disabled={geoBusy}>
              {geoBusy ? "Reading location..." : "Use my current location"}
            </Button>
          ) : null}
          <div>
            <label className={fieldLabel}>Office public IPs / CIDR ranges (one per line, optional)</label>
            <textarea
              disabled={ro}
              rows={4}
              value={loc.ips}
              onChange={(e) => setLoc({ ...loc, ips: e.target.value })}
              className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-50"
              placeholder="203.0.113.10&#10;198.51.100.0/24"
            />
            <p className="mt-1 text-xs text-slate-500">
              Punches are checked by GPS only. The IP is recorded on every punch for audit and does not block punching.
              These entries are used only to let a device on the office network show the QR code.{" "}
              {detectedIp
                ? `The server sees your IP as ${detectedIp}.`
                : "The server could not read your IP. Check ATTENDANCE_TRUSTED_IP_HEADER."}{" "}
              If it shows your CDN or proxy address instead, set ATTENDANCE_TRUSTED_PROXY_HOPS to the number of trusted proxies in front of the app.
            </p>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Company rules</CardTitle>
          <CardDescription>Apply from now forward. Locked months are never recomputed.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          {RULES.map((r) => (
            <div key={r.key}>
              <label className={fieldLabel}>{r.label}</label>
              <Input
                disabled={ro}
                type="number"
                step={r.step ?? "1"}
                min={0}
                value={rules[r.key] ?? ""}
                onChange={(e) => setRules({ ...rules, [r.key]: e.target.value })}
              />
              {r.hint ? <p className="mt-1 text-xs text-slate-500">{r.hint}</p> : null}
            </div>
          ))}
        </CardContent>
      </Card>
      <ErrorText message={error} />
      <OkText message={ok} />
      {!ro ? (
        <Button type="submit" disabled={saving}>
          {saving ? "Saving..." : "Save settings"}
        </Button>
      ) : null}
    </form>
  );
}
