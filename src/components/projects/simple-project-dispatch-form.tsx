"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ScanSerialsButton,
  SerialScanner,
  type SerialScanResult,
} from "@/components/inventory/serial-scanner";
import {
  MAX_SERIALS_PER_ENTRY,
  parseSerialInput,
  serialsPerEntryLimitMessage,
} from "@/lib/inventory";
import { parseApiJson } from "@/lib/api-response";

type ProjectRef = {
  id: string;
  projectNo: string;
  customerName: string;
  customerMobile?: string;
  siteAddress?: string;
  status: string;
};

type AcceptedSerial = {
  id: string;
  serialNumber: string;
  productId: string;
  productName: string;
  warehouseName: string | null;
};

type InvalidSerial = { serialNumber: string; reason: string };

type ProductGroup = {
  productId: string;
  productName: string;
  qty: number;
  serials: AcceptedSerial[];
};

const MOBILE_PATTERN = /^\d{10}$/;

export function SimpleProjectDispatchForm() {
  const router = useRouter();
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<ProjectRef[]>([]);
  const [searched, setSearched] = useState(false);
  const [project, setProject] = useState<ProjectRef | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [newProjectNo, setNewProjectNo] = useState("");
  const [newCustomerName, setNewCustomerName] = useState("");
  const [newMobile, setNewMobile] = useState("");
  const [newLocation, setNewLocation] = useState("");
  const [pasteText, setPasteText] = useState("");
  const [serials, setSerials] = useState<AcceptedSerial[]>([]);
  const [invalidSerials, setInvalidSerials] = useState<InvalidSerial[]>([]);
  const [duplicatesRemoved, setDuplicatesRemoved] = useState<string[]>([]);
  const [receiverName, setReceiverName] = useState("");
  const [receiverMobile, setReceiverMobile] = useState("");
  const [remarks, setRemarks] = useState("");
  const [error, setError] = useState("");
  const [lookingUp, setLookingUp] = useState(false);
  const [loading, setLoading] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const serialsRef = useRef(serials);
  serialsRef.current = serials;

  const groups = useMemo(() => {
    const map = new Map<string, ProductGroup>();
    for (const serial of serials) {
      const existing = map.get(serial.productId);
      if (existing) {
        existing.qty += 1;
        existing.serials.push(serial);
      } else {
        map.set(serial.productId, {
          productId: serial.productId,
          productName: serial.productName,
          qty: 1,
          serials: [serial],
        });
      }
    }
    return [...map.values()];
  }, [serials]);

  const heading = project
    ? `Projects Dispatch - ${project.projectNo} - ${project.customerName}`
    : "Projects Dispatch";

  async function searchProjects() {
    setError("");
    setSearched(true);
    const q = searchQuery.trim();
    const response = await fetch(
      `/api/simple-project-dispatch-projects${q ? `?q=${encodeURIComponent(q)}` : ""}`,
    );
    const data = await parseApiJson(response);
    if (!response.ok) {
      setError(data.message ?? "Unable to search projects.");
      return;
    }
    setSearchResults((data.projects ?? []) as ProjectRef[]);
  }

  function selectProject(row: ProjectRef) {
    setProject(row);
    setSearchResults([]);
    setShowCreate(false);
    setError("");
  }

  async function createProject() {
    setError("");
    const projectNo = newProjectNo.trim();
    if (!projectNo || !newCustomerName.trim()) {
      setError("Register number and customer name are required.");
      return;
    }
    if (!MOBILE_PATTERN.test(newMobile.trim())) {
      setError("Enter a 10-digit customer mobile number.");
      return;
    }
    if (!newLocation.trim()) {
      setError("Location is required.");
      return;
    }
    setLoading(true);
    const response = await fetch("/api/projects/minimal", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectNo,
        customerName: newCustomerName.trim(),
        customerMobile: newMobile.trim(),
        siteAddress: newLocation.trim(),
      }),
    });
    const data = await parseApiJson(response);
    setLoading(false);
    if (!response.ok) {
      setError(data.message ?? "Unable to create project.");
      return;
    }
    selectProject(data as ProjectRef);
  }

  async function validateSerials(rawNumbers: string[]): Promise<{
    acceptedCount: number;
    firstInvalidReason?: string;
  }> {
    if (!project) {
      setError("Select or create a project first.");
      return { acceptedCount: 0, firstInvalidReason: "Select or create a project first." };
    }
    const existing = new Set(serialsRef.current.map((row) => row.serialNumber));
    const incoming = rawNumbers.filter((value) => value && !existing.has(value));
    if (incoming.length === 0) {
      return { acceptedCount: 0, firstInvalidReason: "Serial already added or empty." };
    }

    if (serialsRef.current.length + incoming.length > MAX_SERIALS_PER_ENTRY) {
      const message = serialsPerEntryLimitMessage(serialsRef.current.length + incoming.length);
      setError(message);
      return { acceptedCount: 0, firstInvalidReason: message };
    }

    setLookingUp(true);
    setError("");
    const response = await fetch("/api/simple-project-dispatches/lookup-serials", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: project.id, serialNumbers: incoming }),
    });
    const data = await parseApiJson(response);
    setLookingUp(false);
    if (!response.ok) {
      const message = data.message ?? "Unable to validate serials.";
      setError(message);
      return { acceptedCount: 0, firstInvalidReason: message };
    }

    const accepted: AcceptedSerial[] = (data.valid ?? []).map(
      (row: {
        id: string;
        serialNumber: string;
        product: { id: string; displayName: string };
        warehouse: { name: string } | null;
      }) => ({
        id: row.id,
        serialNumber: row.serialNumber,
        productId: row.product.id,
        productName: row.product.displayName,
        warehouseName: row.warehouse?.name ?? null,
      }),
    );

    setSerials((current) => {
      const seen = new Set(current.map((row) => row.id));
      const next = [...current, ...accepted.filter((row) => !seen.has(row.id))];
      serialsRef.current = next;
      return next;
    });
    setInvalidSerials(data.invalid ?? []);
    setDuplicatesRemoved(data.duplicatesRemoved ?? []);
    setPasteText("");
    return {
      acceptedCount: accepted.length,
      firstInvalidReason: data.invalid?.[0]?.reason,
    };
  }

  async function handlePasteValidate() {
    await validateSerials(parseSerialInput(pasteText));
  }

  async function handleScanResults(serialNumbers: string[]): Promise<SerialScanResult> {
    if (!project) {
      return { ok: false, reason: "Select or create a project first." };
    }
    const result = await validateSerials(serialNumbers);
    if (result.acceptedCount > 0) {
      return { ok: true, message: "Serial added." };
    }
    return {
      ok: false,
      reason: result.firstInvalidReason ?? "Serial not accepted.",
    };
  }

  function removeSerial(serialId: string) {
    setSerials((current) => current.filter((row) => row.id !== serialId));
  }

  /** Save as draft, or confirm (which removes the serials from stock). */
  async function saveOrConfirm(action: "save" | "confirm") {
    if (!project) {
      setError("Select or create a project first.");
      return;
    }
    if (serials.length === 0) {
      setError("Add at least one valid serial number.");
      return;
    }
    if (action === "confirm") {
      if (!receiverName.trim()) {
        setError("Receiver name is required.");
        return;
      }
      if (!MOBILE_PATTERN.test(receiverMobile.trim())) {
        setError("Enter a 10-digit receiver number.");
        return;
      }
    }

    setLoading(true);
    setError("");

    const payload = {
      projectId: project.id,
      receiverName: receiverName.trim() || undefined,
      receiverMobile: receiverMobile.trim() || undefined,
      remarks: remarks.trim() || undefined,
      serials: serials.map((row) => ({ serialId: row.id, productId: row.productId })),
    };

    const createResponse = await fetch("/api/simple-project-dispatches", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const created = await parseApiJson(createResponse);
    if (!createResponse.ok) {
      setLoading(false);
      setError(created.message ?? "Unable to save draft.");
      return;
    }

    if (action === "confirm") {
      const confirmResponse = await fetch(
        `/api/simple-project-dispatches/${created.id}/confirm`,
        { method: "POST" },
      );
      const confirmed = await parseApiJson(confirmResponse);
      setLoading(false);
      if (!confirmResponse.ok) {
        setError(confirmed.message ?? "Unable to confirm dispatch.");
      }
    } else {
      setLoading(false);
    }
    router.push(`/projects/dispatch/${created.id}`);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">
            Project Dispatch
          </p>
          <h1 className="text-2xl font-bold text-slate-900">{heading}</h1>
          <p className="text-sm text-slate-500">
            Search an active project, scan serials from any company, then confirm. Confirmed serials
            leave inventory.
          </p>
        </div>
        <Button variant="outline" asChild>
          <Link href="/projects/dispatch">
            <ArrowLeft className="h-4 w-4" />
            Back
          </Link>
        </Button>
      </div>

      {error ? (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>1. Select project</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {project ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm">
              <span>
                <span className="font-medium">{project.projectNo}</span> · {project.customerName}
                {project.customerMobile ? ` · ${project.customerMobile}` : ""}
                {project.siteAddress ? ` · ${project.siteAddress}` : ""}
              </span>
              <Button type="button" variant="outline" onClick={() => setProject(null)}>
                Change
              </Button>
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <div className="flex-1 space-y-2">
                  <Label htmlFor="projectSearch">Register number, customer name or mobile</Label>
                  <Input
                    id="projectSearch"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void searchProjects();
                      }
                    }}
                    placeholder="Search active projects"
                  />
                </div>
                <Button type="button" onClick={searchProjects}>
                  Search
                </Button>
              </div>
              {searched && searchResults.length === 0 ? (
                <p className="text-sm text-slate-600">No active project found.</p>
              ) : null}
              {searchResults.length > 0 ? (
                <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200">
                  {searchResults.map((row) => (
                    <li key={row.id} className="flex items-center justify-between gap-2 px-4 py-2 text-sm">
                      <span>
                        <span className="font-medium">{row.projectNo}</span> · {row.customerName}
                        {row.customerMobile ? ` · ${row.customerMobile}` : ""}
                        {row.siteAddress ? ` · ${row.siteAddress}` : ""}
                      </span>
                      <Button type="button" variant="outline" onClick={() => selectProject(row)}>
                        Select
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : null}
              <Button type="button" variant="outline" onClick={() => setShowCreate((v) => !v)}>
                <Plus className="h-4 w-4" />
                Create new project
              </Button>
              {showCreate ? (
                <div className="space-y-3 rounded-lg border border-dashed border-slate-300 p-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="newProjectNo">Register number</Label>
                      <Input
                        id="newProjectNo"
                        value={newProjectNo}
                        onChange={(event) => setNewProjectNo(event.target.value)}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="newCustomerName">Customer name</Label>
                      <Input
                        id="newCustomerName"
                        value={newCustomerName}
                        onChange={(event) => setNewCustomerName(event.target.value)}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="newMobile">Mobile number</Label>
                      <Input
                        id="newMobile"
                        inputMode="numeric"
                        value={newMobile}
                        onChange={(event) => setNewMobile(event.target.value)}
                        placeholder="10-digit mobile"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="newLocation">Location</Label>
                      <Input
                        id="newLocation"
                        value={newLocation}
                        onChange={(event) => setNewLocation(event.target.value)}
                      />
                    </div>
                  </div>
                  <Button type="button" onClick={createProject} disabled={loading}>
                    Create and select
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>2. Scan serial numbers</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <textarea
            value={pasteText}
            onChange={(event) => setPasteText(event.target.value)}
            rows={5}
            disabled={!project}
            placeholder="Paste serial numbers (one per line or comma-separated)"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
          />
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={handlePasteValidate}
              disabled={!project || lookingUp || !pasteText.trim()}
            >
              {lookingUp ? "Validating…" : "Validate"}
            </Button>
            <ScanSerialsButton onClick={() => setScannerOpen(true)} disabled={!project} />
          </div>
          {duplicatesRemoved.length > 0 ? (
            <p className="text-sm text-amber-700">
              Removed {duplicatesRemoved.length} duplicate serial
              {duplicatesRemoved.length === 1 ? "" : "s"} automatically.
            </p>
          ) : null}
          {invalidSerials.length > 0 ? (
            <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <p className="font-medium">Blocked serials</p>
              <ul className="mt-1 list-disc pl-5">
                {invalidSerials.map((row) => (
                  <li key={`${row.serialNumber}-${row.reason}`}>
                    {row.serialNumber}: {row.reason}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>3. Receiver</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="receiverName">Receiver name</Label>
            <Input
              id="receiverName"
              value={receiverName}
              onChange={(event) => setReceiverName(event.target.value)}
              placeholder="Site receiver name"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="receiverMobile">Receiver number</Label>
            <Input
              id="receiverMobile"
              inputMode="numeric"
              value={receiverMobile}
              onChange={(event) => setReceiverMobile(event.target.value)}
              placeholder="10-digit mobile"
            />
          </div>
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="remarks">Remarks (optional)</Label>
            <Input id="remarks" value={remarks} onChange={(event) => setRemarks(event.target.value)} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>4. Summary</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {groups.length === 0 ? (
            <p className="text-sm text-slate-500">No accepted serials yet.</p>
          ) : (
            groups.map((group) => (
              <div key={group.productId} className="rounded-lg border border-slate-200 p-4">
                <p className="mb-2 font-medium text-slate-900">
                  {group.productName} — {group.qty} Qty
                </p>
                <ul className="space-y-1">
                  {group.serials.map((serial) => (
                    <li
                      key={serial.id}
                      className="flex items-center justify-between gap-2 rounded bg-slate-50 px-2 py-1 text-sm"
                    >
                      <span>
                        {serial.serialNumber}
                        {serial.warehouseName ? (
                          <span className="text-slate-500"> · {serial.warehouseName}</span>
                        ) : null}
                      </span>
                      <button
                        type="button"
                        className="text-slate-500 hover:text-red-600"
                        onClick={() => removeSerial(serial.id)}
                        aria-label={`Remove ${serial.serialNumber}`}
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
          <p className="text-sm text-slate-600">Total serials: {serials.length}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={loading || !project || serials.length === 0}
              onClick={() => saveOrConfirm("save")}
            >
              Save draft
            </Button>
            <Button
              type="button"
              disabled={loading || !project || serials.length === 0}
              onClick={() => saveOrConfirm("confirm")}
            >
              Confirm dispatch
            </Button>
          </div>
          <p className="text-xs text-slate-500">
            Confirm records the time and your name, and removes the serials from inventory. Cancelling
            a confirmed DC needs Super Admin approval.
          </p>
        </CardContent>
      </Card>

      <SerialScanner
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onScan={handleScanResults}
        title="Scan project dispatch serials"
      />
    </div>
  );
}
