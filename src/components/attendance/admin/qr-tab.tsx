"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ConfirmDialog, ErrorText, OkText, apiJson, errMsg, fieldLabel } from "./shared";

type Account = { id: string; name: string; email: string; status: string } | null;
type Pending = "toggle" | "rotate" | "disable" | "enable" | "reset" | null;

export function QrTab({ isSuperAdmin }: { isSuperAdmin: boolean }) {
  const [qrRequired, setQrRequired] = React.useState<boolean | null>(null);
  const [account, setAccount] = React.useState<Account>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [ok, setOk] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState<Pending>(null);
  const [dialogError, setDialogError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [email, setEmail] = React.useState("");
  const [name, setName] = React.useState("Attendance Display");
  const [password, setPassword] = React.useState("");

  const load = React.useCallback(async () => {
    try {
      const s = await apiJson<{ settings: { qrRequired: boolean } }>("/api/attendance/settings");
      setQrRequired(s.settings.qrRequired);
      if (isSuperAdmin) {
        const a = await apiJson<{ account: Account }>("/api/attendance/display-account");
        setAccount(a.account);
      }
    } catch (e) {
      setError(errMsg(e));
    }
  }, [isSuperAdmin]);
  React.useEffect(() => {
    void load();
  }, [load]);

  async function run(fn: () => Promise<string>) {
    setBusy(true);
    setDialogError(null);
    setError(null);
    setOk(null);
    try {
      setOk(await fn());
      setPending(null);
      setPassword("");
      await load();
    } catch (e) {
      setDialogError(errMsg(e));
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  const post = (body: Record<string, unknown>) =>
    apiJson("/api/attendance/display-account", { method: "POST", body: JSON.stringify(body) });

  function confirm() {
    if (pending === "toggle") {
      return run(async () => {
        await apiJson("/api/attendance/settings/qr-required", {
          method: "PUT",
          body: JSON.stringify({ qrRequired: !qrRequired }),
        });
        return `QR scan is now ${!qrRequired ? "required" : "not required"} on punch.`;
      });
    }
    if (pending === "rotate") {
      return run(async () => {
        await apiJson("/api/attendance/settings", {
          method: "PUT",
          body: JSON.stringify({ location: { rotateQrSecret: true } }),
        });
        return "QR secret rotated. All previously shown QR codes are now invalid.";
      });
    }
    if (pending === "disable" || pending === "enable") {
      return run(async () => {
        await post({ action: pending });
        return `Display login ${pending === "disable" ? "disabled" : "enabled"}.`;
      });
    }
    if (pending === "reset") {
      return run(async () => {
        await post({ action: "reset-password", password });
        return "Display login password reset.";
      });
    }
  }

  async function createAccount(e: React.FormEvent) {
    e.preventDefault();
    await run(async () => {
      await post({ action: "create", email, name: name || undefined, password });
      setEmail("");
      return "Display login created.";
    });
  }

  const dialogs: Record<Exclude<Pending, null>, { title: string; text: React.ReactNode; label: string; destructive?: boolean }> = {
    toggle: {
      title: qrRequired ? "Stop requiring QR scan?" : "Require QR scan on punch?",
      text: qrRequired
        ? "Employees will punch with IP and GPS only. This takes effect for the next punch and is audited."
        : "Every punch will need IP, GPS and a valid QR code. The QR display login must be in use. Takes effect for the next punch and is audited.",
      label: qrRequired ? "Turn off" : "Turn on",
    },
    rotate: {
      title: "Rotate QR secret?",
      text: "This invalidates every QR code currently shown or scanned. The display screen will pick up new codes automatically, but any in-progress punch may fail once.",
      label: "Rotate secret",
      destructive: true,
    },
    disable: {
      title: "Disable display login?",
      text: "The QR display screen will stop working until the login is enabled again.",
      label: "Disable",
      destructive: true,
    },
    enable: { title: "Enable display login?", text: "The display login will be able to sign in again.", label: "Enable" },
    reset: {
      title: "Reset display password?",
      text: (
        <div className="space-y-2">
          <p>The current password stops working immediately. Any signed-in display screen may need to sign in again.</p>
          <label className={fieldLabel}>New password (min 10 characters)</label>
          <Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
      ),
      label: "Reset password",
      destructive: true,
    },
  };

  return (
    <div className="space-y-4">
      <ErrorText message={pending ? null : error} />
      <OkText message={ok} />
      <Card>
        <CardHeader>
          <CardTitle>Require QR scan on punch</CardTitle>
          <CardDescription>
            On: every punch needs IP, GPS and a valid QR. Off: employees punch with IP and GPS only. Existing punches are unchanged.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex items-center gap-3">
          <button
            type="button"
            role="switch"
            aria-checked={qrRequired === true}
            aria-label="Require QR scan on punch"
            disabled={qrRequired === null}
            onClick={() => {
              setDialogError(null);
              setPending("toggle");
            }}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors disabled:opacity-50 ${qrRequired ? "bg-emerald-600" : "bg-slate-300"}`}
          >
            <span className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${qrRequired ? "translate-x-5" : "translate-x-0.5"}`} />
          </button>
          <span className="text-sm text-slate-700">{qrRequired === null ? "Loading..." : qrRequired ? "QR required" : "QR not required"}</span>
        </CardContent>
      </Card>

      {isSuperAdmin ? (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Rotate QR secret</CardTitle>
              <CardDescription>Invalidates all outstanding QR codes. Use if a QR was photographed or shared.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <Button
                variant="destructive"
                onClick={() => {
                  setDialogError(null);
                  setPending("rotate");
                }}
              >
                Rotate secret
              </Button>
              <p className="text-xs text-slate-500">
                The signing key itself comes from the <code>ATTENDANCE_QR_SECRET</code> environment variable (16+ characters), set on the server. QR cannot be required until it is set. Changing the variable also invalidates all QR codes.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>QR display login</CardTitle>
              <CardDescription>A dedicated login that only opens the QR display screen at the office.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {account ? (
                <>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-medium">{account.name}</span>
                    <span className="text-slate-500">{account.email}</span>
                    <Badge variant={account.status === "ACTIVE" ? "success" : "warning"}>{account.status}</Badge>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {account.status === "ACTIVE" ? (
                      <Button variant="outline" onClick={() => { setDialogError(null); setPending("disable"); }}>
                        Disable
                      </Button>
                    ) : (
                      <Button variant="outline" onClick={() => { setDialogError(null); setPending("enable"); }}>
                        Enable
                      </Button>
                    )}
                    <Button variant="outline" onClick={() => { setDialogError(null); setPassword(""); setPending("reset"); }}>
                      Reset password
                    </Button>
                  </div>
                </>
              ) : (
                <form onSubmit={createAccount} className="grid gap-3 sm:grid-cols-3 sm:items-end">
                  <div>
                    <label className={fieldLabel}>Login email</label>
                    <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
                  </div>
                  <div>
                    <label className={fieldLabel}>Display name</label>
                    <Input value={name} onChange={(e) => setName(e.target.value)} />
                  </div>
                  <div>
                    <label className={fieldLabel}>Password (min 10)</label>
                    <Input type="password" required minLength={10} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
                  </div>
                  <Button type="submit" disabled={busy}>
                    Create display login
                  </Button>
                </form>
              )}
            </CardContent>
          </Card>
        </>
      ) : null}

      {pending ? (
        <ConfirmDialog
          title={dialogs[pending].title}
          description={dialogs[pending].text}
          confirmLabel={dialogs[pending].label}
          destructive={dialogs[pending].destructive}
          busy={busy}
          error={dialogError}
          onConfirm={confirm}
          onCancel={() => setPending(null)}
        />
      ) : null}
    </div>
  );
}
