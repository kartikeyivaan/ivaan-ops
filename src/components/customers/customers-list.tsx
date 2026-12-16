"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Plus, Upload, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CollapsibleFilterCard } from "@/components/ui/collapsible-filter-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { ListPageShell } from "@/components/ui/list-page-shell";
import { ListPaginationControls } from "@/components/ui/list-pagination-controls";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { CUSTOMER_TYPES, formatCustomerType } from "@/lib/customers";
import { CustomerImportWizard } from "@/components/customers/customer-import-wizard";
import { BulkReassignDialog } from "@/components/customers/bulk-reassign-dialog";
import type { CustomerListItem } from "@/lib/customer-service";

type SalesExecutive = { id: string; name: string; email: string };

export function CustomersList({
  initialCustomers,
  initialTotal,
  initialPage = 1,
  initialPageSize = 50,
  salesExecutives,
  canEdit,
  canReassign,
  initialOutstandingOnly = false,
  initialStatus = "ACTIVE",
}: {
  initialCustomers: CustomerListItem[];
  initialTotal?: number;
  initialPage?: number;
  initialPageSize?: number;
  salesExecutives: SalesExecutive[];
  canEdit: boolean;
  canReassign: boolean;
  initialOutstandingOnly?: boolean;
  initialStatus?: "ACTIVE" | "INACTIVE" | "ALL";
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [customers, setCustomers] = useState(initialCustomers);
  const [total, setTotal] = useState(initialTotal ?? initialCustomers.length);
  const [page, setPage] = useState(initialPage);
  const [pageSize] = useState(initialPageSize);
  const [q, setQ] = useState("");
  const [city, setCity] = useState("");
  const [customerType, setCustomerType] = useState("");
  const [assignedSalesUserId, setAssignedSalesUserId] = useState("");
  const [outstandingOnly, setOutstandingOnly] = useState(initialOutstandingOnly);
  const [status, setStatus] = useState(initialStatus);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [showImport, setShowImport] = useState(false);
  const [showReassign, setShowReassign] = useState(false);
  const [loading, setLoading] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  useEffect(() => {
    setCustomers(initialCustomers);
    setTotal(initialTotal ?? initialCustomers.length);
    setPage(initialPage);
  }, [initialCustomers, initialTotal, initialPage]);

  useEffect(() => {
    if (searchParams.get("updated") !== "1") return;
    setSuccessMessage("Customer updated successfully.");
    router.replace("/sales/customers", { scroll: false });
  }, [searchParams, router]);

  async function fetchCustomers(nextPage: number) {
    setLoading(true);
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (city) params.set("city", city);
    if (customerType) params.set("customerType", customerType);
    if (assignedSalesUserId) params.set("assignedSalesUserId", assignedSalesUserId);
    if (outstandingOnly) params.set("outstandingOnly", "true");
    if (status !== "ACTIVE") params.set("status", status);
    params.set("page", String(nextPage));
    params.set("pageSize", String(pageSize));

    const query = params.toString();
    router.replace(query ? `/sales/customers?${query}` : "/sales/customers", { scroll: false });

    const response = await fetch(`/api/customers?${query}`);
    const data = await response.json();
    setLoading(false);
    if (response.ok) {
      const nextItems = data.items ?? data;
      setCustomers(nextItems);
      setTotal(data.total ?? (Array.isArray(nextItems) ? nextItems.length : 0));
      setPage(data.page ?? nextPage);
    }
  }

  async function applyFilters() {
    setPage(1);
    await fetchCustomers(1);
  }

  function toggleSelection(id: string) {
    setSelectedIds((current) =>
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <ListPageShell
        toolbar={
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="text-2xl font-bold text-slate-900">Customers</h1>
                <p className="text-sm text-slate-500">Company-owned customers with assigned sales executives.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {canEdit ? (
                  <>
                    <Button variant="outline" onClick={() => setShowImport(true)}>
                      <Upload className="h-4 w-4" />
                      Import Excel
                    </Button>
                    <Button asChild>
                      <Link href="/sales/customers/new">
                        <Plus className="h-4 w-4" />
                        New Customer
                      </Link>
                    </Button>
                  </>
                ) : null}
                {canReassign ? (
                  <Button
                    variant="secondary"
                    disabled={selectedIds.length === 0}
                    onClick={() => setShowReassign(true)}
                  >
                    <Users className="h-4 w-4" />
                    Reassign ({selectedIds.length})
                  </Button>
                ) : null}
              </div>
            </div>

            {successMessage ? (
              <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
                {successMessage}
              </div>
            ) : null}

            <CollapsibleFilterCard title="Search & Filter" contentClassName="grid gap-4 md:grid-cols-4">
              <div className="space-y-2">
                <Label htmlFor="q">Search</Label>
                <Input id="q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, GST, code" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="city">City</Label>
                <Input id="city" value={city} onChange={(e) => setCity(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="customerType">Type</Label>
                <select
                  id="customerType"
                  className="flex h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm"
                  value={customerType}
                  onChange={(e) => setCustomerType(e.target.value)}
                >
                  <option value="">All</option>
                  {CUSTOMER_TYPES.map((type) => (
                    <option key={type.value} value={type.value}>
                      {type.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="executive">Sales Executive</Label>
                <select
                  id="executive"
                  className="flex h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm"
                  value={assignedSalesUserId}
                  onChange={(e) => setAssignedSalesUserId(e.target.value)}
                >
                  <option value="">All</option>
                  {salesExecutives.map((user) => (
                    <option key={user.id} value={user.id}>
                      {user.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="customerStatus">Status</Label>
                <select
                  id="customerStatus"
                  className="flex h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm"
                  value={status}
                  onChange={(e) => setStatus(e.target.value as "ACTIVE" | "INACTIVE" | "ALL")}
                >
                  <option value="ACTIVE">Active</option>
                  <option value="INACTIVE">Inactive (deleted)</option>
                  <option value="ALL">All</option>
                </select>
              </div>
              <div className="md:col-span-3 flex flex-wrap items-end gap-3">
                <label className="flex h-10 items-center gap-2 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    checked={outstandingOnly}
                    onChange={(event) => setOutstandingOnly(event.target.checked)}
                    className="h-4 w-4 rounded border-slate-300"
                  />
                  Outstanding only
                </label>
                <Button onClick={applyFilters} disabled={loading}>
                  {loading ? "Searching..." : "Apply filters"}
                </Button>
              </div>
            </CollapsibleFilterCard>
          </>
        }
        footer={
          <ListPaginationControls
            page={page}
            pageSize={pageSize}
            total={total}
            loading={loading}
            onPageChange={(nextPage) => {
              setPage(nextPage);
              void fetchCustomers(nextPage);
            }}
          />
        }
      >
        <Table responsive>
          <TableHeader>
            <TableRow>
              {canReassign ? <TableHead className="w-10" /> : null}
              <TableHead>Customer</TableHead>
              <TableHead>City</TableHead>
              <TableHead>GST</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Executive</TableHead>
              <TableHead>Outstanding</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {customers.map((customer) => (
              <TableRow key={customer.id}>
                {canReassign ? (
                  <TableCell>
                    <input
                      type="checkbox"
                      checked={selectedIds.includes(customer.id)}
                      onChange={() => toggleSelection(customer.id)}
                    />
                  </TableCell>
                ) : null}
                <TableCell data-label="Customer">
                  <Link
                    href={`/sales/customers/${customer.id}`}
                    className="font-medium text-emerald-700 hover:underline"
                  >
                    {customer.customerName}
                  </Link>
                  {canEdit ? (
                    <p className="text-xs">
                      <Link
                        href={`/sales/customers/${customer.id}/edit`}
                        className="font-medium text-emerald-700 hover:underline"
                      >
                        {customer.customerCode}
                      </Link>
                    </p>
                  ) : (
                    <p className="text-xs text-slate-500">{customer.customerCode}</p>
                  )}
                </TableCell>
                <TableCell data-label="City">{customer.city ?? "—"}</TableCell>
                <TableCell data-label="GST">{customer.gstNumber}</TableCell>
                <TableCell data-label="Type">{formatCustomerType(customer.customerType)}</TableCell>
                <TableCell data-label="Executive">{customer.assignedSalesUser.name}</TableCell>
                <TableCell data-label="Outstanding">
                  ₹{customer.metrics.outstandingValue.toLocaleString("en-IN")}
                </TableCell>
                <TableCell data-label="Status">
                  <Badge variant={customer.status === "ACTIVE" ? "success" : "danger"}>
                    {customer.status}
                  </Badge>
                </TableCell>
              </TableRow>
            ))}
            {customers.length === 0 ? (
              <TableRow>
                <TableCell colSpan={canReassign ? 8 : 7} className="text-center text-slate-500">
                  No customers found.
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </ListPageShell>

      {showImport ? (
        <CustomerImportWizard
          onClose={() => setShowImport(false)}
          onImported={() => {
            setShowImport(false);
            router.refresh();
            applyFilters();
          }}
        />
      ) : null}

      {showReassign ? (
        <BulkReassignDialog
          customerIds={selectedIds}
          salesExecutives={salesExecutives}
          onClose={() => setShowReassign(false)}
          onReassigned={() => {
            setShowReassign(false);
            setSelectedIds([]);
            router.refresh();
            applyFilters();
          }}
        />
      ) : null}
    </div>
  );
}
