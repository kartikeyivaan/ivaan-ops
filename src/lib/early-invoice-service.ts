/**
 * Early invoicing: Accounts records an invoice for a PI's dispatch-today
 * quantities before the goods leave. The request lives on its own until a
 * delivery challan is confirmed, when it feeds the normal InvoiceHandover.
 *
 * REQUESTED → INVOICED → COMPLETED, or REJECTED / WITHDRAWN / CANCELLED.
 * An INVOICED request keeps a balance (qty − dispatchedQty) until dispatched.
 */
import {
  ApprovalModuleType,
  ApprovalRequestStatus,
  DispatchStatus,
  EarlyInvoiceStatus,
  InvoiceHandoverStatus,
  PiEditRequestStatus,
  type Prisma,
  type PrismaClient,
} from "@prisma/client";
import {
  documentationCreateCompletionFields,
  documentationCreateHistoryRemarks,
  resolveDocumentationInitialStatus,
} from "@/lib/dcr-documentation-eligibility";
import { getRemainingQty } from "@/lib/dispatches";
import { decimalToNumber } from "@/lib/inventory";
import {
  notifyEarlyInvoiceAccounts,
  notifyEarlyInvoiceRecorded,
  notifyEarlyInvoiceRejected,
} from "@/lib/notification-service";
import { isDispatchTodayActive } from "@/lib/proforma-invoices";
import { calculateLineSubtotal, roundMoney } from "@/lib/quotations";
import { writeAuditLogTx } from "@/lib/audit";

type Tx = Prisma.TransactionClient;

const EPSILON = 0.0005;

const qtyRound = (value: number) => Math.round(value * 1000) / 1000;

function balanceOf(line: { qty: unknown; dispatchedQty: unknown }) {
  return qtyRound(
    decimalToNumber(line.qty as Prisma.Decimal) -
      decimalToNumber(line.dispatchedQty as Prisma.Decimal),
  );
}

const normalizeVehicle = (value: string | null | undefined) =>
  (value ?? "").replace(/[^a-z0-9]/gi, "").toUpperCase();

async function auditRequest(
  tx: Tx,
  request: { id: string; companyId: string },
  performedBy: string,
  reference: string,
  newValue: Prisma.InputJsonObject,
) {
  await writeAuditLogTx(tx, {
    tableName: "early_invoice_requests",
    recordId: request.id,
    action: "UPDATE",
    newValue,
    performedBy,
    companyId: request.companyId,
    reference,
  });
}

/** True once Accounts has invoiced and some quantity is still to leave. */
export async function hasInvoicedBalance(client: PrismaClient | Tx, piId: string) {
  const row = await client.earlyInvoiceRequest.findFirst({
    where: { piId, status: EarlyInvoiceStatus.INVOICED },
    select: { id: true },
  });
  return Boolean(row);
}

/** Blocks changes that would invalidate a recorded early invoice. */
export async function assertNoInvoicedEarlyInvoice(client: PrismaClient | Tx, piId: string) {
  if (await hasInvoicedBalance(client, piId)) throw new Error("EARLY_INVOICE_LOCKED");
}

/** While a request is open, the dispatch-today quantities cannot change. */
export async function assertEarlyInvoiceQtyUnchanged(
  client: PrismaClient | Tx,
  piId: string,
  items: Array<{ id: string; dispatchTodayPlannedQty: unknown }>,
  plannedByItem: Map<string, number>,
) {
  const open = await client.earlyInvoiceRequest.findFirst({
    where: {
      piId,
      status: { in: [EarlyInvoiceStatus.REQUESTED, EarlyInvoiceStatus.INVOICED] },
    },
    select: { id: true },
  });
  if (!open) return;
  for (const item of items) {
    const next = plannedByItem.get(item.id);
    if (next == null || item.dispatchTodayPlannedQty == null) continue;
    const current = decimalToNumber(item.dispatchTodayPlannedQty as Prisma.Decimal);
    if (Math.abs(next - current) > EPSILON) throw new Error("EARLY_INVOICE_QTY_LOCKED");
  }
}

/** Drops requests Accounts has not invoiced yet (recall, PI change, expiry). */
export async function withdrawPendingEarlyInvoices(
  client: PrismaClient | Tx,
  input: { piIds: string[]; performedById?: string; reason: string },
) {
  if (input.piIds.length === 0) return;
  await client.earlyInvoiceRequest.updateMany({
    where: { piId: { in: input.piIds }, status: EarlyInvoiceStatus.REQUESTED },
    data: {
      status: EarlyInvoiceStatus.WITHDRAWN,
      closedReason: input.reason,
      closedById: input.performedById ?? null,
      closedAt: new Date(),
    },
  });
}

export async function requestEarlyInvoice(
  prisma: PrismaClient,
  input: { companyId: string; piId: string; requestedById: string; vehicleNo: string },
) {
  const vehicleNo = input.vehicleNo.trim();
  if (!vehicleNo) throw new Error("VEHICLE_NUMBER_REQUIRED");

  return prisma.$transaction(async (tx) => {
    const pi = await tx.proformaInvoice.findFirst({
      where: { id: input.piId, companyId: input.companyId },
      include: {
        items: true,
        editRequests: { where: { status: PiEditRequestStatus.PENDING }, select: { id: true } },
      },
    });
    if (!pi) throw new Error("NOT_FOUND");
    if (!isDispatchTodayActive(pi.dispatchTodayDate, new Date(), pi.dispatchTodayMarkedAt)) {
      throw new Error("DISPATCH_TODAY_NOT_ACTIVE");
    }
    const pendingApproval = await tx.approvalRequest.findFirst({
      where: {
        moduleType: ApprovalModuleType.DISPATCH_TODAY,
        moduleId: pi.id,
        status: ApprovalRequestStatus.PENDING,
      },
      select: { id: true },
    });
    if (pendingApproval) throw new Error("DISPATCH_TODAY_NOT_ACTIVE");
    if (pi.editRequests.length > 0) throw new Error("PI_EDIT_PENDING");

    const open = await tx.earlyInvoiceRequest.findFirst({
      where: {
        piId: pi.id,
        status: { in: [EarlyInvoiceStatus.REQUESTED, EarlyInvoiceStatus.INVOICED] },
      },
      select: { id: true },
    });
    if (open) throw new Error("EARLY_INVOICE_ALREADY_OPEN");

    const lines = pi.items.flatMap((item) => {
      const remaining = getRemainingQty(
        decimalToNumber(item.qty),
        decimalToNumber(item.dispatchedQty),
      );
      const qty =
        item.dispatchTodayPlannedQty == null
          ? remaining
          : Math.min(remaining, decimalToNumber(item.dispatchTodayPlannedQty));
      return qty > 0
        ? [{ piItemId: item.id, productId: item.productId, qty, rate: item.rate, gstRate: item.gstRate }]
        : [];
    });
    if (lines.length === 0) throw new Error("DISPATCH_TODAY_QTY_REQUIRED");

    // Pin quantities that were left at "full remaining" so the DC cannot exceed them.
    for (const line of lines) {
      await tx.proformaInvoiceItem.update({
        where: { id: line.piItemId },
        data: { dispatchTodayPlannedQty: line.qty },
      });
    }
    await tx.proformaInvoice.update({
      where: { id: pi.id },
      data: { dispatchDraftVehicleNo: vehicleNo },
    });

    const request = await tx.earlyInvoiceRequest.create({
      data: {
        companyId: input.companyId,
        piId: pi.id,
        customerId: pi.customerId,
        vehicleNo,
        requestedById: input.requestedById,
        lines: { create: lines },
      },
    });
    await auditRequest(tx, request, input.requestedById, pi.piNo, {
      status: EarlyInvoiceStatus.REQUESTED,
      vehicleNo,
    });
    await notifyEarlyInvoiceAccounts(tx, {
      companyId: input.companyId,
      title: "Early invoice requested",
      message: `Early invoice requested for ${pi.piNo} (vehicle ${vehicleNo}).`,
    });
    return request;
  });
}

async function loadRequestFor(
  tx: Tx,
  input: { companyId: string; requestId: string },
  status: EarlyInvoiceStatus,
) {
  const request = await tx.earlyInvoiceRequest.findFirst({
    where: { id: input.requestId, companyId: input.companyId },
    include: { proformaInvoice: { select: { piNo: true, salesUserId: true } }, lines: true },
  });
  if (!request) throw new Error("NOT_FOUND");
  if (request.status !== status) throw new Error("INVALID_STATUS");
  return request;
}

export async function recordEarlyInvoice(
  prisma: PrismaClient,
  input: {
    companyId: string;
    requestId: string;
    invoiceNumber: string;
    invoiceDate: Date;
    recordedById: string;
  },
) {
  const invoiceNumber = input.invoiceNumber.trim();
  if (!invoiceNumber) throw new Error("INVOICE_NUMBER_REQUIRED");

  return prisma.$transaction(async (tx) => {
    const request = await loadRequestFor(tx, input, EarlyInvoiceStatus.REQUESTED);
    const updated = await tx.earlyInvoiceRequest.update({
      where: { id: request.id },
      data: {
        status: EarlyInvoiceStatus.INVOICED,
        invoiceNumber,
        invoiceDate: input.invoiceDate,
        recordedById: input.recordedById,
        recordedAt: new Date(),
      },
    });
    await auditRequest(tx, request, input.recordedById, request.proformaInvoice.piNo, {
      status: EarlyInvoiceStatus.INVOICED,
      invoiceNumber,
    });
    await notifyEarlyInvoiceRecorded(tx, {
      companyId: input.companyId,
      userIds: [request.requestedById, request.proformaInvoice.salesUserId],
      piNo: request.proformaInvoice.piNo,
      invoiceNumber,
    });
    return updated;
  });
}

export async function rejectEarlyInvoice(
  prisma: PrismaClient,
  input: { companyId: string; requestId: string; reason: string; rejectedById: string },
) {
  const reason = input.reason.trim();
  if (!reason) throw new Error("REASON_REQUIRED");

  return prisma.$transaction(async (tx) => {
    const request = await loadRequestFor(tx, input, EarlyInvoiceStatus.REQUESTED);
    const updated = await tx.earlyInvoiceRequest.update({
      where: { id: request.id },
      data: {
        status: EarlyInvoiceStatus.REJECTED,
        closedReason: reason,
        closedById: input.rejectedById,
        closedAt: new Date(),
      },
    });
    await auditRequest(tx, request, input.rejectedById, request.proformaInvoice.piNo, {
      status: EarlyInvoiceStatus.REJECTED,
      reason,
    });
    await notifyEarlyInvoiceRejected(tx, {
      userIds: [request.requestedById, request.proformaInvoice.salesUserId],
      piNo: request.proformaInvoice.piNo,
      reason,
    });
    return updated;
  });
}

/** Restart the 48-hour window once a PI is no longer held by an early invoice. */
async function restartDispatchTodayWindow(tx: Tx, piId: string) {
  await tx.proformaInvoice.updateMany({
    where: { id: piId, dispatchTodayDate: { not: null } },
    data: { dispatchTodayMarkedAt: new Date() },
  });
}

/** Accounts cancels a recorded early invoice before (all of) it has been dispatched. */
export async function cancelEarlyInvoice(
  prisma: PrismaClient,
  input: { companyId: string; requestId: string; reason: string; cancelledById: string },
) {
  const reason = input.reason.trim();
  if (!reason) throw new Error("REASON_REQUIRED");

  return prisma.$transaction(async (tx) => {
    const request = await loadRequestFor(tx, input, EarlyInvoiceStatus.INVOICED);
    // A short-dispatch correction must be resolved from the queue, not here.
    const correction = await tx.invoiceHandover.findFirst({
      where: {
        earlyInvoiceRequestId: request.id,
        status: InvoiceHandoverStatus.CORRECTION_REQUIRED,
      },
      select: { id: true },
    });
    if (correction) throw new Error("CORRECTION_PENDING");

    const updated = await tx.earlyInvoiceRequest.update({
      where: { id: request.id },
      data: {
        status: EarlyInvoiceStatus.CANCELLED,
        closedReason: reason,
        closedById: input.cancelledById,
        closedAt: new Date(),
      },
    });
    await restartDispatchTodayWindow(tx, request.piId);
    await auditRequest(tx, request, input.cancelledById, request.proformaInvoice.piNo, {
      status: EarlyInvoiceStatus.CANCELLED,
      reason,
    });
    await notifyEarlyInvoiceRejected(tx, {
      userIds: [request.requestedById, request.proformaInvoice.salesUserId],
      piNo: request.proformaInvoice.piNo,
      reason,
      cancelled: true,
    });
    return updated;
  });
}

/** Set each line to what has actually left, so the request carries no balance. */
async function closeBalance(tx: Tx, requestId: string) {
  const lines = await tx.earlyInvoiceLine.findMany({ where: { requestId } });
  for (const line of lines) {
    await tx.earlyInvoiceLine.update({
      where: { id: line.id },
      data: { qty: line.dispatchedQty },
    });
  }
}

/**
 * Called by recordInvoice when Accounts enters a revised number against a
 * short-dispatch correction: the revised invoice covers only what left.
 */
export async function completeRevisedEarlyInvoice(
  tx: Tx,
  input: { requestId: string; invoiceNumber: string; invoiceDate: Date },
) {
  await closeBalance(tx, input.requestId);
  await tx.earlyInvoiceRequest.update({
    where: { id: input.requestId },
    data: {
      status: EarlyInvoiceStatus.COMPLETED,
      invoiceNumber: input.invoiceNumber,
      invoiceDate: input.invoiceDate,
    },
  });
}

/** The two non-revision ways to resolve a short-dispatch correction. */
export async function resolveEarlyInvoiceCorrection(
  prisma: PrismaClient,
  input: {
    companyId: string;
    handoverId: string;
    action: "KEEP_OPEN" | "CANCEL";
    resolvedById: string;
  },
) {
  return prisma.$transaction(async (tx) => {
    const handover = await tx.invoiceHandover.findFirst({
      where: { id: input.handoverId, companyId: input.companyId },
      include: { dispatch: { select: { status: true, dcNo: true } } },
    });
    if (!handover) throw new Error("NOT_FOUND");
    if (
      handover.status !== InvoiceHandoverStatus.CORRECTION_REQUIRED ||
      !handover.earlyInvoiceRequestId ||
      handover.dispatch.status !== DispatchStatus.DISPATCHED
    ) {
      throw new Error("INVALID_STATUS");
    }

    if (input.action === "KEEP_OPEN") {
      return tx.invoiceHandover.update({
        where: { id: handover.id },
        data: {
          status: InvoiceHandoverStatus.INVOICE_RECORDED,
          correctionNote: null,
          recordedById: input.resolvedById,
          recordedAt: new Date(),
        },
      });
    }

    // Cancel: the DC goes back to the queue as an ordinary invoice entry.
    await tx.earlyInvoiceRequest.update({
      where: { id: handover.earlyInvoiceRequestId },
      data: {
        status: EarlyInvoiceStatus.CANCELLED,
        closedReason: `Cancelled after short dispatch on ${handover.dispatch.dcNo}`,
        closedById: input.resolvedById,
        closedAt: new Date(),
      },
    });
    return tx.invoiceHandover.update({
      where: { id: handover.id },
      data: {
        status: InvoiceHandoverStatus.PENDING_INVOICE,
        remarks: `Early invoice ${handover.invoiceNumber ?? ""} cancelled after short dispatch.`,
        invoiceNumber: null,
        invoiceDate: null,
        recordedById: null,
        recordedAt: null,
        correctionNote: null,
        earlyInvoiceRequestId: null,
        earlyInvoiceQty: {},
      },
    });
  });
}

/**
 * Runs inside DC confirmation. Returns false when no early invoice applies, so
 * the caller creates the ordinary pending invoice entry.
 */
export async function applyEarlyInvoiceOnDispatch(
  tx: Tx,
  input: {
    companyId: string;
    piId: string;
    dispatchId: string;
    customerId: string;
    dcNo: string;
    vehicleNo: string | null;
    performedById: string;
    /** Qty dispatched by this DC per PI item (kit units for kits). */
    dispatchedByItem: Map<string, number>;
    creditStatus: Parameters<typeof resolveDocumentationInitialStatus>[0]["creditStatus"];
    productNames: string[];
  },
): Promise<boolean> {
  // Goods left before Accounts acted: it becomes an ordinary invoice entry.
  await withdrawPendingEarlyInvoices(tx, {
    piIds: [input.piId],
    performedById: input.performedById,
    reason: `Dispatched on ${input.dcNo} before the invoice was recorded`,
  });

  const requests = await tx.earlyInvoiceRequest.findMany({
    where: { piId: input.piId, status: EarlyInvoiceStatus.INVOICED },
    include: {
      lines: true,
      proformaInvoice: {
        select: { piNo: true, salesUser: { select: { name: true } } },
      },
    },
    orderBy: { recordedAt: "asc" },
  });
  if (requests.length === 0) return false;

  const left = new Map(input.dispatchedByItem);
  const covered: Record<string, number> = {};
  const used: typeof requests = [];
  let short = 0;

  for (const request of requests) {
    let drew = false;
    let remaining = 0;
    for (const line of request.lines) {
      const balance = balanceOf(line);
      const take = qtyRound(Math.max(0, Math.min(balance, left.get(line.piItemId) ?? 0)));
      if (take > 0) {
        drew = true;
        left.set(line.piItemId, qtyRound((left.get(line.piItemId) ?? 0) - take));
        covered[line.piItemId] = qtyRound((covered[line.piItemId] ?? 0) + take);
        await tx.earlyInvoiceLine.update({
          where: { id: line.id },
          data: { dispatchedQty: qtyRound(decimalToNumber(line.dispatchedQty) + take) },
        });
      }
      remaining = qtyRound(remaining + balance - take);
    }
    if (!drew) continue;
    used.push(request);
    short = qtyRound(short + remaining);
    if (remaining <= EPSILON) {
      await tx.earlyInvoiceRequest.update({
        where: { id: request.id },
        data: { status: EarlyInvoiceStatus.COMPLETED },
      });
    }
  }
  if (used.length === 0) return false;

  const primary = used[used.length - 1]!;
  const piNo = primary.proformaInvoice.piNo;
  const salesName = primary.proformaInvoice.salesUser.name;
  const numbers = used.map((request) => request.invoiceNumber).join(", ");
  const extra = qtyRound([...left.values()].reduce((sum, qty) => sum + Math.max(0, qty), 0));
  const coveredTotal = qtyRound(Object.values(covered).reduce((sum, qty) => sum + qty, 0));

  const notes: string[] = [];
  if (extra > EPSILON) {
    notes.push(
      `${coveredTotal} already invoiced on ${numbers}. Record a second invoice for the extra ${extra}.`,
    );
  }
  if (short > EPSILON) {
    notes.push(`Short dispatch: ${short} invoiced but not sent. Check with ${salesName}.`);
  }
  const status =
    extra > EPSILON
      ? InvoiceHandoverStatus.PENDING_INVOICE
      : short > EPSILON
        ? InvoiceHandoverStatus.CORRECTION_REQUIRED
        : InvoiceHandoverStatus.INVOICE_RECORDED;
  const billedEarly = status !== InvoiceHandoverStatus.PENDING_INVOICE;

  const handover = await tx.invoiceHandover.create({
    data: {
      dispatchId: input.dispatchId,
      companyId: input.companyId,
      customerId: input.customerId,
      status,
      correctionNote: notes.join(" ") || null,
      earlyInvoiceRequestId: primary.id,
      earlyInvoiceQty: covered,
      ...(billedEarly
        ? {
            invoiceNumber: primary.invoiceNumber,
            invoiceDate: primary.invoiceDate,
            recordedById: primary.recordedById,
            recordedAt: primary.recordedAt,
          }
        : {}),
    },
  });

  // Documentation starts only now that the goods have left.
  if (billedEarly) {
    const initialStatus = resolveDocumentationInitialStatus({
      creditStatus: input.creditStatus,
      lines: input.productNames.map((productDisplayName) => ({ productDisplayName })),
    });
    await tx.documentationRecord.create({
      data: {
        dispatchId: input.dispatchId,
        invoiceHandoverId: handover.id,
        companyId: input.companyId,
        customerId: input.customerId,
        status: initialStatus,
        ...documentationCreateCompletionFields(initialStatus, input.performedById),
        statusHistory: {
          create: {
            toStatus: initialStatus,
            changedById: input.performedById,
            remarks: documentationCreateHistoryRemarks(initialStatus, "invoice_recorded"),
          },
        },
      },
    });
  }

  if (notes.length) {
    await notifyEarlyInvoiceAccounts(tx, {
      companyId: input.companyId,
      title: "Early invoice needs attention",
      message: `${input.dcNo} (PI ${piNo}): ${notes.join(" ")}`,
    });
  }
  if (normalizeVehicle(input.vehicleNo) !== normalizeVehicle(primary.vehicleNo)) {
    await notifyEarlyInvoiceAccounts(tx, {
      companyId: input.companyId,
      title: "Vehicle changed after early invoice",
      message: `${input.dcNo} (invoice ${primary.invoiceNumber}): left on ${input.vehicleNo ?? "—"}, invoiced for ${primary.vehicleNo}.`,
    });
  }
  return true;
}

export type CarriedEarlyInvoice = {
  vehicleNo: string;
  plannedByItem: Map<string, number>;
};

/**
 * Runs inside DC cancel approval, before revoke tasks are raised: puts the
 * quantity back on the early invoice so it attaches to the re-dispatch.
 * Returns what should go back into Dispatch Today, or null if not applicable.
 */
export async function restoreEarlyInvoiceOnDispatchCancel(
  tx: Tx,
  input: { dispatchId: string; dcNo: string; piId: string },
): Promise<CarriedEarlyInvoice | null> {
  const handover = await tx.invoiceHandover.findUnique({
    where: { dispatchId: input.dispatchId },
  });
  const covered = (handover?.earlyInvoiceQty ?? null) as Record<string, number> | null;
  if (!handover || !covered || Object.keys(covered).length === 0) return null;

  const left = new Map(Object.entries(covered));
  const requests = await tx.earlyInvoiceRequest.findMany({
    where: {
      piId: input.piId,
      status: { in: [EarlyInvoiceStatus.INVOICED, EarlyInvoiceStatus.COMPLETED] },
    },
    include: { lines: true },
    orderBy: { recordedAt: "desc" },
  });

  let carriedNumber = false;
  let vehicleNo: string | null = null;
  const plannedByItem = new Map<string, number>();
  for (const request of requests) {
    let returned = false;
    for (const line of request.lines) {
      const give = qtyRound(
        Math.min(left.get(line.piItemId) ?? 0, decimalToNumber(line.dispatchedQty)),
      );
      if (give <= 0) continue;
      returned = true;
      left.set(line.piItemId, qtyRound(left.get(line.piItemId)! - give));
      const dispatchedQty = qtyRound(decimalToNumber(line.dispatchedQty) - give);
      line.dispatchedQty = dispatchedQty as unknown as Prisma.Decimal;
      await tx.earlyInvoiceLine.update({ where: { id: line.id }, data: { dispatchedQty } });
    }
    if (!returned) continue;
    if (request.invoiceNumber === handover.invoiceNumber) carriedNumber = true;
    vehicleNo ??= request.vehicleNo;
    await tx.earlyInvoiceRequest.update({
      where: { id: request.id },
      data: { status: EarlyInvoiceStatus.INVOICED },
    });
    for (const line of request.lines) {
      const balance = balanceOf(line);
      if (balance > 0) {
        plannedByItem.set(line.piItemId, qtyRound((plannedByItem.get(line.piItemId) ?? 0) + balance));
      }
    }
  }
  if (vehicleNo === null) return null;

  // The early invoice moves on to the re-dispatch, so it must not be revoked.
  // A separate second invoice recorded for extra quantity is revoked as usual.
  if (carriedNumber || handover.status !== InvoiceHandoverStatus.INVOICE_RECORDED) {
    await tx.invoiceHandover.update({
      where: { id: handover.id },
      data: {
        status: InvoiceHandoverStatus.INVOICE_CANCELLED,
        correctionNote: null,
        remarks: `DC ${input.dcNo} cancelled; early invoice carried to the re-dispatch.`,
        earlyInvoiceQty: {},
      },
    });
  }
  return { vehicleNo, plannedByItem };
}

const requestInclude = {
  customer: { select: { id: true, customerName: true } },
  requestedBy: { select: { id: true, name: true } },
  recordedBy: { select: { id: true, name: true } },
  proformaInvoice: { select: { piNo: true, salesUser: { select: { id: true, name: true } } } },
} as const;

export async function listEarlyInvoiceRequests(
  prisma: PrismaClient,
  companyId: string,
  status: "REQUESTED" | "INVOICED",
) {
  return prisma.earlyInvoiceRequest.findMany({
    where: { companyId, status },
    include: requestInclude,
    orderBy: { createdAt: "asc" },
  });
}

/** Latest request for the PI screen: the open one, else the last outcome. */
export async function getPiEarlyInvoice(prisma: PrismaClient, companyId: string, piId: string) {
  const row = await prisma.earlyInvoiceRequest.findFirst({
    where: { piId, companyId },
    orderBy: { createdAt: "desc" },
  });
  if (!row) return null;
  return {
    status: row.status,
    vehicleNo: row.vehicleNo,
    invoiceNumber: row.invoiceNumber,
    closedReason: row.closedReason,
  };
}

/** Same shape as the invoice handover detail, without serial numbers. */
export async function getEarlyInvoiceDetail(
  prisma: PrismaClient,
  companyId: string,
  requestId: string,
) {
  const request = await prisma.earlyInvoiceRequest.findFirst({
    where: { id: requestId, companyId },
    include: {
      customer: { select: { id: true, customerName: true } },
      lines: {
        include: {
          product: {
            select: { id: true, displayName: true, pricingType: true, capacity: true },
          },
        },
      },
      proformaInvoice: {
        include: {
          salesUser: { select: { id: true, name: true } },
          payments: {
            include: { recordedBy: { select: { id: true, name: true } } },
            orderBy: { paymentDate: "desc" },
          },
        },
      },
    },
  });
  if (!request) return null;
  const pi = request.proformaInvoice;

  const lines = request.lines.map((line) => {
    const qty = decimalToNumber(line.qty);
    const rate = decimalToNumber(line.rate);
    const capacity = decimalToNumber(line.product.capacity);
    const subtotal = calculateLineSubtotal({
      pricingType: line.product.pricingType,
      capacity,
      qty,
      rate,
    });
    return {
      id: line.id,
      qty,
      rate,
      amount: roundMoney(subtotal * (1 + decimalToNumber(line.gstRate) / 100)),
      product: {
        id: line.product.id,
        displayName: line.product.displayName,
        pricingType: line.product.pricingType,
        capacity,
      },
      serials: [],
    };
  });
  const payments = pi.payments.map((payment) => ({
    id: payment.id,
    amount: decimalToNumber(payment.amount),
    paymentDate: payment.paymentDate.toISOString().slice(0, 10),
    paymentMode: payment.paymentMode,
    receivedInAccount: payment.receivedInAccount,
    referenceNo: payment.referenceNo,
    notes: payment.notes,
    recordedBy: payment.recordedBy,
  }));
  const totalPaid = roundMoney(payments.reduce((sum, payment) => sum + payment.amount, 0));
  const totalValue = decimalToNumber(pi.totalValue);

  return {
    id: request.id,
    status: request.status,
    invoiceNumber: request.invoiceNumber,
    invoiceDate: request.invoiceDate?.toISOString().slice(0, 10) ?? null,
    customer: request.customer,
    dispatch: {
      id: null,
      dcNo: null,
      dispatchDate: null,
      vehicleNo: request.vehicleNo,
      driverName: pi.dispatchDraftDriverName,
      receiverName: pi.dispatchDraftReceiverName,
      receiverMobile: pi.dispatchDraftReceiverMobile,
      notes: pi.dispatchDraftNotes,
      totalAmount: roundMoney(lines.reduce((sum, line) => sum + line.amount, 0)),
      lines,
    },
    proformaInvoice: {
      id: pi.id,
      piNo: pi.piNo,
      totalValue,
      salesUser: pi.salesUser,
      payments,
      totalPaid,
      outstanding: roundMoney(Math.max(0, totalValue - totalPaid)),
      creditStatus: pi.creditStatus,
      creditDueDate: pi.creditDueDate?.toISOString().slice(0, 10) ?? null,
    },
  };
}
