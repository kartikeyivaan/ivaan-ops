"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { Html5Qrcode } from "html5-qrcode";
import { Button } from "@/components/ui/button";

/** Opens the rear camera and calls onScan once with the first decoded QR text. */
export function QrScanner({
  onScan,
  onCancel,
}: {
  onScan: (text: string) => void;
  onCancel: () => void;
}) {
  const reactId = useId();
  const readerId = `attendance-qr-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [error, setError] = useState("");
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  useEffect(() => {
    let cancelled = false;
    let scanner: Html5Qrcode | null = null;
    let started = false;
    let done = false;

    async function start() {
      try {
        const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import("html5-qrcode");
        if (cancelled) return;
        scanner = new Html5Qrcode(readerId, {
          formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
          verbose: false,
        });
        await scanner.start(
          { facingMode: "environment" },
          {
            fps: 10,
            qrbox: (w, h) => {
              const edge = Math.max(120, Math.floor(Math.min(w, h) * 0.75));
              return { width: edge, height: edge };
            },
          },
          (text) => {
            if (done) return;
            done = true;
            onScanRef.current(text.trim());
          },
          () => undefined,
        );
        started = true;
        if (cancelled) await stop();
      } catch (e) {
        if (cancelled) return;
        const name = e instanceof Error ? e.name : "";
        setError(
          name === "NotAllowedError" || String(e).includes("Permission")
            ? "Camera permission was denied. Allow camera access in your browser settings and try again."
            : "Could not open the camera. Check that no other app is using it and try again.",
        );
      }
    }

    async function stop() {
      if (!scanner) return;
      try {
        if (started) await scanner.stop();
        scanner.clear();
      } catch {
        /* already stopped */
      }
      started = false;
    }

    void start();
    return () => {
      cancelled = true;
      void stop();
    };
  }, [readerId]);

  return (
    <div className="space-y-3">
      <p className="text-sm font-medium text-slate-800">Scan the QR shown on the office display.</p>
      <div id={readerId} className="min-h-64 w-full overflow-hidden rounded-lg bg-slate-900" />
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      <Button type="button" variant="outline" className="w-full" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}
