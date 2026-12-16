import {
  ApprovalModuleType,
  ApprovalRequestStatus,
  DispatchStatus,
  InventoryEventStatus,
  InventoryEventType,
  InventoryTransactionType,
  ItemApprovalStatus,
  LotStatus,
  PiCrossCompanyTransferPlanStatus,
  PiEditRequestStatus,
  Prisma,
  ProformaInvoiceStatus,
  QuotationStatus,
  SerialStatus,
  type PrismaClient,
} from "@prisma/client";
import { writeAuditLogTx } from "@/lib/audit";
import { releaseBankAllocationsForCancelledPi } from "@/lib/bank-allocation-service";
import {
  BANKING_AUDIT_EVENTS,
  writeBankingAuditTx,
} from "@/lib/banking-audit";
import {
  createOrReplaceCrossCompanyPlan,
  prepareDispatchTodayCrossCompany,
  type SerializedPlan,
} from "@/lib/cross-company-transfer-service";
import {
  assertDispatchTodayPlannedQtyTotal,
  clearDispatchTodayPlannedQtyForPi,
  persistDispatchTodayPlannedQty,
  resolveDispatchTodayPlannedQtyMap,
  type DispatchTodayPlannedLineInput,
} from "@/lib/dispatch-today-planned-qty";
import {
  assertEarlyInvoiceQtyUnchanged,
  assertNoInvoicedEarlyInvoice,
  hasInvoicedBalance,
  withdrawPendingEarlyInvoices,
} from "@/lib/early-invoice-service";
import { decimalToNumber } from "@/lib/inventory";
import { isSameGroupProductSwapOnly } from "@/lib/product-group";
import { createEvent } from "@/lib/inventory-event-service";
import {
  findEarliestAvailabilityDate,
  findFeasibleReservationStartDate,
  type InventoryProjectionDay,
} from "@/lib/inventory-projection";
import { getInventoryProjection } from "@/lib/inventory-projection-service";
import { isPcmCompany } from "@/lib/quotation-warnings";
import { ISE_COMPANY_CODE } from "@/lib/company-scope";
import {
  explodeItemsForFulfillment,
  mergeFulfillmentQuantities,
} from "@/lib/kit-fulfillment";
import {
  notifyBookingApprovalNeeded,
  notifyBookingCreated,
  notifyDispatchTodayApprovalNeeded,
  notifyPiCancelApprovalNeeded,
  notifyPiCancelled,
  notifyPiEditApprovalNeeded,
  notifyPiEditDecided,
  notifyWarehouseDispatchToday,
  notifyWarehouseDispatchTodayRecalled,
} from "@/lib/notification-service";
import {
  assertCustomerCreditClear,
  clearPiCreditIfPaid,
  serializePiCredit,
} from "@/lib/pi-credit-service";
import { hasApprovedPiCredit } from "@/lib/pi-credit";
import {
  buildDispatchTodayApprovalCopy,
  calculateAdvanceRequired,
  calculateOutstanding,
  canClosePartialDispatchPi,
  canEditProformaInvoice,
  canRequestBooking,
  canUnbookProformaInvoice,
  dispatchQueueClearData,
  getPiRemainingQty,
  daysUntilCommittedDispatch,
  dispatchTodayExpiredWhere,
  formatDispatchTodayApprovalMessage,
  formatDispatchTodayConfirmationMessage,
  generateProformaInvoiceNumber,
  isDispatchTodayActive,
  isReadyForDispatch,
  maxPaymentAmountOnEdit,
  needsEarlyDispatchTodayApproval,
  piEditAddedQtyByProduct,
  planPiEditLines,
  resolveBookingRequirement,
  toDateOnly,
} from "@/lib/proforma-invoices";
import { calculateLineAmounts, roundMoney } from "@/lib/quotations";
import { endOfBusinessDay, parseBusinessDate } from "@/lib/business-dates";
import {
  resolveListPagination,
  toPaginatedList,
  type ListPaginationInput,
} from "@/lib/list-pagination";
import { addCalendarDays } from "@/lib/working-days";
import { createWorkingDaysService } from "@/lib/working-days-service";

export const piInclude = {
  company: {
    select: {
      id: true,
      name: true,
      code: true,
      isDemo: true,
      address: true,
      city: true,
      state: true,
      pincode: true,
      phone: true,
      email: true,
      gstNumber: true,
      tagline: true,
      bankDetails: true,
      termsAndConditions: true,
    },
  },
  customer: {
    select: {
      id: true,
      customerName: true,
      contactPersonName: true,
      customerCode: true,
      gstNumber: true,
      address: true,
      city: true,
      state: true,
      pinCode: true,
      mobile: true,
      email: true,
    },
  },
  salesUser: {
    select: { id: true, name: true, email: true, mobile: true, officialContactNumber: true },
  },
  quotation: {
    select: {
      id: true,
      quotationNo: true,
      deliveryTermMode: true,
      bookingAllowed: true,
      requiredPaymentPercent: true,
      dispatchMinDays: true,
      dispatchMaxDays: true,
    },
  },
  warehouse: { select: { id: true, name: true, code: true } },
  bookedBy: { select: { id: true, name: true } },
  closedBy: { select: { id: true, name: true } },
  dispatchTodayMarkedBy: { select: { id: true, name: true } },
  creditRequestedBy: { select: { id: true, name: true } },
  creditSmApprovedBy: { select: { id: true, name: true } },
  creditAccountsApprovedBy: { select: { id: true, name: true } },
  items: {
    include: {
      product: {
        select: {
          id: true,
          displayName: true,
          pricingType: true,
          capacity: true,
          capacityUnit: true,
          gstRate: true,
          hsn: true,
          serialTracking: true,
        },
      },
    },
  },
  payments: {
    include: {
      recordedBy: { select: { id: true, name: true } },
      bankTransaction: {
        select: {
          id: true,
          paymentCode: true,
          referenceNumber: true,
          transactionDate: true,
        },
      },
      bankAllocations: {
        where: { allocationStatus: "ACTIVE" },
        select: { id: true, allocatedAmount: true },
      },
    },
    orderBy: { paymentDate: "desc" as const },
  },
  earlyInvoiceRequests: {
    where: { status: "INVOICED" as const },
    select: { id: true },
    take: 1,
  },
  editRequests: {
    where: { status: "PENDING" as const },
    take: 1,
    orderBy: { createdAt: "desc" as const },
    include: {
      requestedBy: { select: { id: true, name: true } },
      proposedCustomer: { select: { id: true, customerName: true, gstNumber: true } },
    },
  },
} satisfies Prisma.ProformaInvoiceInclude;

export type ProformaInvoiceRecord = Prisma.ProformaInvoiceGetPayload<{
  include: typeof piInclude;
}>;

type PiLineInput = {
  productId: string;
  qty: number;
  rate: number;
};

type ProposedPiEditLine = {
  productId: string;
  qty: number;
  rate: number;
  gstRate: number;
  lineTotal: number;
  displayName: string;
};

function parseProposedPiEditLines(value: Prisma.JsonValue): ProposedPiEditLine[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const row = entry as Record<string, unknown>;
    if (typeof row.productId !== "string") return [];
    return [
      {
        productId: row.productId,
        qty: Number(row.qty) || 0,
        rate: Number(row.rate) || 0,
        gstRate: Number(row.gstRate) || 0,
        lineTotal: Number(row.lineTotal) || 0,
        displayName: typeof row.displayName === "string" ? row.displayName : "Product",
      },
    ];
  });
}

function serializePendingPiEdit(pi: ProformaInvoiceRecord) {
  const row = pi.editRequests[0];
  if (!row) return null;
  return {
    id: row.id,
    requestedBy: row.requestedBy,
    requestedAt: row.createdAt.toISOString(),
    customer: row.proposedCustomer,
    notes: row.proposedNotes,
    issue: row.proposedIssue,
    totalValue: decimalToNumber(row.proposedTotalValue),
    lines: parseProposedPiEditLines(row.proposedLines),
  };
}

function serializePi(
  pi: ProformaInvoiceRecord,
  options?: {
    pendingDispatchTodayApproval?: boolean;
    crossCompanyTransfer?: SerializedPlan | null;
  },
) {
  const totalPaid = roundMoney(
    pi.payments.reduce((sum, payment) => sum + decimalToNumber(payment.amount), 0),
  );
  const totalValue = decimalToNumber(pi.totalValue);
  const outstanding = calculateOutstanding(totalValue, totalPaid);
  const requirement = resolveBookingRequirement(
    {
      deliveryTermMode: pi.deliveryTermMode,
      bookingAllowed: pi.bookingAllowed,
      requiredPaymentPercent:
        pi.requiredPaymentPercent == null
          ? null
          : decimalToNumber(pi.requiredPaymentPercent),
    },
    pi.quotation
      ? {
          deliveryTermMode: pi.quotation.deliveryTermMode,
          bookingAllowed: pi.quotation.bookingAllowed,
          requiredPaymentPercent:
            pi.quotation.requiredPaymentPercent == null
              ? null
              : decimalToNumber(pi.quotation.requiredPaymentPercent),
        }
      : null,
  );

  const today = toDateOnly(new Date());
  const todayString = today.toISOString().slice(0, 10);
  const requiredDispatchMinDate = pi.requiredDispatchMinDate
    ? pi.requiredDispatchMinDate.toISOString().slice(0, 10)
    : null;
  const requiredDispatchMaxDate = pi.requiredDispatchMaxDate
    ? pi.requiredDispatchMaxDate.toISOString().slice(0, 10)
    : null;
  const dispatchTodayDate = pi.dispatchTodayDate
    ? pi.dispatchTodayDate.toISOString().slice(0, 10)
    : null;
  const daysUntilCommitted = daysUntilCommittedDispatch(
    requiredDispatchMinDate,
    todayString,
  );
  const creditApproved = hasApprovedPiCredit(pi.creditStatus);
  const readyForDispatch = isReadyForDispatch(pi.status, outstanding, {
    hasApprovedCredit: creditApproved,
  });
  const dispatchTodayActive = isDispatchTodayActive(
    dispatchTodayDate,
    new Date(),
    pi.dispatchTodayMarkedAt,
    Boolean(pi.earlyInvoiceRequests?.length),
  );
  const credit = serializePiCredit(pi, outstanding);

  return {
    id: pi.id,
    piNo: pi.piNo,
    status: pi.status,
    piDate: pi.piDate.toISOString().slice(0, 10),
    totalValue,
    notes: pi.notes,
    bookedAt: pi.bookedAt?.toISOString() ?? null,
    deliveryTermMode: pi.deliveryTermMode,
    bookingAllowed: pi.bookingAllowed,
    requiredPaymentPercent:
      pi.requiredPaymentPercent == null
        ? null
        : decimalToNumber(pi.requiredPaymentPercent),
    dispatchMinDays: pi.dispatchMinDays,
    dispatchMaxDays: pi.dispatchMaxDays,
    deliveryTermNoteSnapshot: pi.deliveryTermNoteSnapshot,
    requiredDispatchMinDate,
    requiredDispatchMaxDate,
    daysUntilCommittedDispatch: daysUntilCommitted,
    dispatchToday: {
      date: dispatchTodayDate,
      active: dispatchTodayActive,
      markedAt: pi.dispatchTodayMarkedAt?.toISOString() ?? null,
      markedBy: pi.dispatchTodayMarkedBy ?? null,
      pendingApproval: options?.pendingDispatchTodayApproval ?? false,
      needsEarlyApproval: needsEarlyDispatchTodayApproval(
        requiredDispatchMinDate,
        todayString,
      ),
      draft: {
        vehicleNo: pi.dispatchDraftVehicleNo,
        driverName: pi.dispatchDraftDriverName,
        receiverName: pi.dispatchDraftReceiverName,
        receiverMobile: pi.dispatchDraftReceiverMobile,
        notes: pi.dispatchDraftNotes,
      },
    },
    crossCompanyTransfer: options?.crossCompanyTransfer ?? null,
    canEdit: canEditProformaInvoice({
      status: pi.status,
      hasPendingEdit: pi.editRequests.length > 0,
    }),
    canUnbook: canUnbookProformaInvoice({ status: pi.status }),
    canClosePartial: canClosePartialDispatchPi({ status: pi.status }),
    closedAt: pi.closedAt?.toISOString() ?? null,
    closedRemarks: pi.closedRemarks,
    closedBy: pi.closedBy,
    pendingEdit: serializePendingPiEdit(pi),
    customer: pi.customer,
    salesUser: pi.salesUser,
    quotation: pi.quotation
      ? {
          ...pi.quotation,
          requiredPaymentPercent:
            pi.quotation.requiredPaymentPercent == null
              ? null
              : decimalToNumber(pi.quotation.requiredPaymentPercent),
        }
      : pi.quotation,
    warehouse: pi.warehouse,
    bookedBy: pi.bookedBy,
    items: pi.items.map((item) => {
      const qty = decimalToNumber(item.qty);
      const dispatchedQty = decimalToNumber(item.dispatchedQty);
      return {
        id: item.id,
        qty,
        dispatchedQty,
        remainingQty: getPiRemainingQty(qty, dispatchedQty),
        dispatchTodayPlannedQty:
          item.dispatchTodayPlannedQty == null
            ? null
            : decimalToNumber(item.dispatchTodayPlannedQty),
        rate: decimalToNumber(item.rate),
        gstRate: decimalToNumber(item.gstRate),
        lineTotal: decimalToNumber(item.lineTotal),
        product: item.product,
      };
    }),
    payments: pi.payments.map((payment) => ({
      id: payment.id,
      amount: decimalToNumber(payment.amount),
      paymentDate: payment.paymentDate.toISOString().slice(0, 10),
      paymentMode: payment.paymentMode,
      receivedInAccount: payment.receivedInAccount,
      referenceNo: payment.referenceNo,
      notes: payment.notes,
      verificationStatus: payment.verificationStatus,
      bankTransactionId: payment.bankTransactionId,
      bankTransaction: payment.bankTransaction
        ? {
            id: payment.bankTransaction.id,
            paymentCode: payment.bankTransaction.paymentCode,
            referenceNumber: payment.bankTransaction.referenceNumber,
            transactionDate: payment.bankTransaction.transactionDate
              .toISOString()
              .slice(0, 10),
          }
        : null,
      hasActiveBankAllocation: payment.bankAllocations.length > 0,
      recordedBy: payment.recordedBy,
    })),
    credit,
    paymentSummary: {
      totalPaid,
      outstanding,
      requiredPaymentPercent: requirement.requiredPaymentPercent,
      advanceRequired: calculateAdvanceRequired(
        totalValue,
        requirement.requiredPaymentPercent,
      ),
      canRequestBooking: canRequestBooking(totalValue, totalPaid, requirement, {
        hasApprovedCredit: creditApproved,
      }),
      bookingBlockedReason: requirement.reason ?? null,
      readyForDispatch,
      canMarkDispatchToday: readyForDispatch && !dispatchTodayActive,
      hasApprovedCredit: creditApproved,
    },
  };
}

async function buildPiLines(
  prisma: PrismaClient | Prisma.TransactionClient,
  input: {
    companyId: string;
    lines: PiLineInput[];
    piDate: Date;
  },
) {
  if (input.lines.length === 0) throw new Error("LINES_REQUIRED");

  const built = [];
  for (const line of input.lines) {
    const product = await prisma.product.findFirst({
      where: { id: line.productId, isActive: true },
    });
    if (!product) throw new Error("PRODUCT_NOT_FOUND");

    const amounts = calculateLineAmounts({
      pricingType: product.pricingType,
      capacity: decimalToNumber(product.capacity),
      qty: line.qty,
      rate: line.rate,
      gstRate: decimalToNumber(product.gstRate),
    });

    built.push({
      productId: line.productId,
      qty: line.qty,
      rate: line.rate,
      gstRate: decimalToNumber(product.gstRate),
      lineTotal: amounts.lineTotal,
    });
  }

  return built;
}

async function buildProposedPiEditLines(
  prisma: PrismaClient | Prisma.TransactionClient,
  input: {
    companyId: string;
    lines: PiLineInput[];
    piDate: Date;
  },
): Promise<ProposedPiEditLine[]> {
  const built = await buildPiLines(prisma, input);
  const products = await prisma.product.findMany({
    where: { id: { in: built.map((line) => line.productId) } },
    select: { id: true, displayName: true },
  });
  const nameMap = new Map(products.map((product) => [product.id, product.displayName]));
  return built.map((line) => ({
    ...line,
    displayName: nameMap.get(line.productId) ?? "Product",
  }));
}

async function isPiEditSameGroupSwapOnly(
  prisma: PrismaClient | Prisma.TransactionClient,
  currentItems: Array<{ productId: string; qty: unknown; rate: unknown }>,
  proposedLines: ProposedPiEditLine[],
): Promise<boolean> {
  const productIds = [
    ...new Set([
      ...currentItems.map((item) => item.productId),
      ...proposedLines.map((line) => line.productId),
    ]),
  ];
  const products = await prisma.product.findMany({
    where: { id: { in: productIds } },
    select: { id: true, groupCategory: true },
  });
  return isSameGroupProductSwapOnly(
    currentItems.map((item) => ({
      productId: item.productId,
      qty: decimalToNumber(item.qty as Parameters<typeof decimalToNumber>[0]),
      rate: decimalToNumber(item.rate as Parameters<typeof decimalToNumber>[0]),
    })),
    proposedLines.map((line) => ({
      productId: line.productId,
      qty: line.qty,
      rate: line.rate,
    })),
    new Map(products.map((product) => [product.id, product.groupCategory])),
  );
}

function normalizePiNotes(notes?: string | null) {
  const trimmed = notes?.trim();
  return trimmed ? trimmed : null;
}

function piEditMatchesCurrent(
  pi: { notes: string | null; items: Array<{ productId: string; qty: { toNumber(): number } | number | string; rate: { toNumber(): number } | number | string }> },
  input: { notes?: string | null },
  proposedLines: ProposedPiEditLine[],
) {
  if (normalizePiNotes(pi.notes) !== normalizePiNotes(input.notes)) return false;
  if (pi.items.length !== proposedLines.length) return false;

  const currentLines = pi.items
    .map((item) => ({
      productId: item.productId,
      qty: decimalToNumber(item.qty),
      rate: decimalToNumber(item.rate),
    }))
    .sort((a, b) => a.productId.localeCompare(b.productId));

  const nextLines = proposedLines
    .map((line) => ({
      productId: line.productId,
      qty: line.qty,
      rate: line.rate,
    }))
    .sort((a, b) => a.productId.localeCompare(b.productId));

  return currentLines.every(
    (line, index) =>
      line.productId === nextLines[index]?.productId &&
      line.qty === nextLines[index]?.qty &&
      line.rate === nextLines[index]?.rate,
  );
}

type PiEditFreshBooking = {
  warehouseId: string;
  quantitiesByProduct: Map<
    string,
    { qty: number; serialTracking: boolean; displayName: string }
  >;
  coverage: BookingStockCoverage;
  usingCrossCompanyShortfall: boolean;
  dispatchMinString: string;
  dispatchMaxString: string;
};

type PiEditDecimal = { toNumber(): number } | number | string;

/**
 * Partially dispatched PI edits that add qty (new line or qty increase) need a
 * fresh booking for the extra units. Runs the stock check before anything is
 * written; throws the usual projected-stock error when nothing can cover it.
 */
async function prepareFreshBookingForPiEdit(
  prisma: PrismaClient,
  input: {
    companyId: string;
    pi: {
      status: ProformaInvoiceStatus;
      warehouseId: string | null;
      requiredDispatchMaxDate: Date | null;
      items: Array<{ productId: string; qty: PiEditDecimal }>;
    };
    proposedLines: Array<{ productId: string; qty: number }>;
  },
): Promise<PiEditFreshBooking | null> {
  if (input.pi.status !== ProformaInvoiceStatus.PARTIALLY_DISPATCHED) return null;

  const added = piEditAddedQtyByProduct(
    input.pi.items.map((item) => ({
      productId: item.productId,
      qty: decimalToNumber(item.qty as Parameters<typeof decimalToNumber>[0]),
    })),
    input.proposedLines,
  );
  if (added.size === 0) return null;
  if (!input.pi.warehouseId) throw new Error("WAREHOUSE_REQUIRED");

  const products = await prisma.product.findMany({
    where: { id: { in: [...added.keys()] } },
    include: { category: true },
  });
  const fulfillmentLines = await explodeItemsForFulfillment(
    prisma,
    products.map((product) => ({
      productId: product.id,
      qty: added.get(product.id) ?? 0,
      serialTracking: product.serialTracking,
      displayName: product.displayName,
      categoryName: product.category.name,
    })),
  );
  const quantitiesByProduct = mergeFulfillmentQuantities(fulfillmentLines);

  const dispatchMinString = new Date().toISOString().slice(0, 10);
  const committedMax = input.pi.requiredDispatchMaxDate
    ? input.pi.requiredDispatchMaxDate.toISOString().slice(0, 10)
    : dispatchMinString;
  const dispatchMaxString = committedMax > dispatchMinString ? committedMax : dispatchMinString;

  const coverage = await assessBookingStockCoverage(prisma, {
    companyId: input.companyId,
    warehouseId: input.pi.warehouseId,
    quantitiesByProduct,
    dispatchMinString,
    dispatchMaxString,
    checkDateString: dispatchMinString,
  });
  const decision = resolveBookingStockDecision({
    shortages: coverage.shortages,
    coveringCompanyCodes: coverage.coveringCompanyCodes,
    allowCrossCompanyShortfall: true,
  });
  if (decision === "UNAVAILABLE") {
    throw new Error(encodeInsufficientProjectedStockError(coverage.shortages[0]!));
  }

  return {
    warehouseId: input.pi.warehouseId,
    quantitiesByProduct,
    coverage,
    usingCrossCompanyShortfall: coverage.shortages.length > 0,
    dispatchMinString,
    dispatchMaxString,
  };
}

async function applyPartialDispatchPiEditTx(
  tx: Prisma.TransactionClient,
  input: {
    companyId: string;
    pi: {
      id: string;
      piNo: string;
      status: ProformaInvoiceStatus;
      customerId: string;
      totalValue: PiEditDecimal;
      items: Array<{
        id: string;
        productId: string;
        qty: PiEditDecimal;
        dispatchedQty: PiEditDecimal;
        dispatchTodayPlannedQty: PiEditDecimal | null;
      }>;
    };
    performedById: string;
    notes: string | null;
    builtLines: Array<{
      productId: string;
      qty: number;
      rate: number;
      gstRate: number;
      lineTotal: number;
    }>;
    totalValue: number;
    freshBooking: PiEditFreshBooking | null;
  },
) {
  const toNumber = (value: PiEditDecimal) =>
    decimalToNumber(value as Parameters<typeof decimalToNumber>[0]);
  const itemsById = new Map(input.pi.items.map((item) => [item.id, item]));

  // Re-checked here (not only at request time): dispatches may have shipped
  // while the edit was waiting for approval.
  const plan = planPiEditLines(
    input.pi.items.map((item) => ({
      id: item.id,
      productId: item.productId,
      dispatchedQty: toNumber(item.dispatchedQty),
    })),
    input.builtLines,
  );

  if (plan.deleteItemIds.length > 0) {
    const history = await tx.dispatchLine.count({
      where: { proformaInvoiceItemId: { in: plan.deleteItemIds } },
    });
    if (history > 0) throw new Error("LINE_HAS_DISPATCH_HISTORY");
    await tx.proformaInvoiceItem.deleteMany({ where: { id: { in: plan.deleteItemIds } } });
  }

  let everyLineDispatched = plan.createProposedIndexes.length === 0;
  for (const { itemId, proposedIndex } of plan.updates) {
    const item = itemsById.get(itemId)!;
    const line = input.builtLines[proposedIndex]!;
    const dispatched = toNumber(item.dispatchedQty);
    const remaining = Math.max(0, line.qty - dispatched);
    if (remaining > 1e-9) everyLineDispatched = false;

    const planned =
      item.dispatchTodayPlannedQty == null ? null : toNumber(item.dispatchTodayPlannedQty);
    await tx.proformaInvoiceItem.update({
      where: { id: itemId },
      data: {
        qty: line.qty,
        rate: line.rate,
        gstRate: line.gstRate,
        lineTotal: line.lineTotal,
        ...(planned != null
          ? { dispatchTodayPlannedQty: remaining > 1e-9 ? Math.min(planned, remaining) : null }
          : {}),
      },
    });
  }

  for (const index of plan.createProposedIndexes) {
    const line = input.builtLines[index]!;
    await tx.proformaInvoiceItem.create({
      data: {
        piId: input.pi.id,
        productId: line.productId,
        qty: line.qty,
        rate: line.rate,
        gstRate: line.gstRate,
        lineTotal: line.lineTotal,
      },
    });
  }

  if (input.freshBooking) {
    const fresh = input.freshBooking;
    await bookInventoryForPi(tx, {
      companyId: input.companyId,
      warehouseId: fresh.warehouseId,
      piId: input.pi.id,
      piNo: input.pi.piNo,
      items: [...fresh.quantitiesByProduct.entries()].map(([productId, entry]) => ({
        productId,
        qty: entry.qty,
        serialTracking: entry.serialTracking,
      })),
      performedById: input.performedById,
      allowCrossCompanyShortfall: fresh.usingCrossCompanyShortfall,
    });
    for (const [productId, entry] of fresh.quantitiesByProduct) {
      const reservationStart =
        fresh.coverage.reservationStartByProduct.get(productId) ?? fresh.dispatchMinString;
      const reservationEnd =
        reservationStart > fresh.dispatchMaxString ? reservationStart : fresh.dispatchMaxString;
      await createEvent(tx, {
        companyId: input.companyId,
        warehouseId: fresh.warehouseId,
        productId,
        eventType: InventoryEventType.BOOKING_RESERVATION,
        quantity: entry.qty,
        effectiveDate: new Date(),
        expectedMinDate: new Date(`${reservationStart}T00:00:00.000Z`),
        expectedMaxDate: new Date(`${reservationEnd}T00:00:00.000Z`),
        sourceType: "PROFORMA_INVOICE",
        sourceId: input.pi.id,
        sourceNumber: input.pi.piNo,
        notes: `Fresh booking for ${input.pi.piNo} edit (added qty)`,
        createdById: input.performedById,
      });
    }
  }

  const nextStatus = everyLineDispatched
    ? ProformaInvoiceStatus.FULLY_DISPATCHED
    : ProformaInvoiceStatus.PARTIALLY_DISPATCHED;

  if (nextStatus === ProformaInvoiceStatus.FULLY_DISPATCHED) {
    await releasePiBookingReservations(tx, {
      companyId: input.companyId,
      piId: input.pi.id,
      piNo: input.pi.piNo,
      performedById: input.performedById,
      notes: `Released leftover booking after edit of ${input.pi.piNo}`,
    });
  }

  const updated = await tx.proformaInvoice.update({
    where: { id: input.pi.id },
    data: { notes: input.notes, totalValue: input.totalValue, status: nextStatus },
    include: piInclude,
  });

  await writeAuditLogTx(tx, {
    tableName: "proforma_invoices",
    recordId: input.pi.id,
    action: "UPDATE",
    oldValue: {
      customerId: input.pi.customerId,
      totalValue: toNumber(input.pi.totalValue),
      status: input.pi.status,
      itemCount: input.pi.items.length,
    },
    newValue: {
      customerId: updated.customerId,
      totalValue: input.totalValue,
      status: updated.status,
      itemCount: input.builtLines.length,
      partialDispatchEdit: true,
    },
    performedBy: input.performedById,
    companyId: input.companyId,
    reference: input.pi.piNo,
  });

  return updated;
}

async function applyProformaInvoiceEditTx(
  tx: Prisma.TransactionClient,
  input: {
    companyId: string;
    pi: {
      id: string;
      piNo: string;
      status: ProformaInvoiceStatus;
      piDate: Date;
      customerId: string;
      totalValue: { toNumber(): number } | number | string;
      items: Array<{
        id: string;
        productId: string;
        qty: { toNumber(): number } | number | string;
        rate: { toNumber(): number } | number | string;
        dispatchedQty: { toNumber(): number } | number | string;
        dispatchTodayPlannedQty: { toNumber(): number } | number | string | null;
      }>;
    };
    freshBooking?: PiEditFreshBooking | null;
    performedById: string;
    notes?: string | null;
    issue?: boolean;
    builtLines: Array<{
      productId: string;
      qty: number;
      rate: number;
      gstRate: number;
      lineTotal: number;
      displayName?: string;
    }>;
    totalValue: number;
  },
) {
  // Every route that rewrites PI lines ends here (direct edits and approvals).
  await assertNoInvoicedEarlyInvoice(tx, input.pi.id);
  await withdrawPendingEarlyInvoices(tx, {
    piIds: [input.pi.id],
    performedById: input.performedById,
    reason: "PI was edited",
  });
  const notes = normalizePiNotes(input.notes);

  if (input.pi.status === ProformaInvoiceStatus.PARTIALLY_DISPATCHED) {
    return applyPartialDispatchPiEditTx(tx, {
      companyId: input.companyId,
      pi: input.pi,
      performedById: input.performedById,
      notes,
      builtLines: input.builtLines,
      totalValue: input.totalValue,
      freshBooking: input.freshBooking ?? null,
    });
  }

  const nextStatus =
    input.pi.status === ProformaInvoiceStatus.DRAFT && input.issue
      ? ProformaInvoiceStatus.ISSUED
      : input.pi.status;

  await tx.proformaInvoiceItem.deleteMany({ where: { piId: input.pi.id } });

  const itemCreates = input.builtLines.map(({ productId, qty, rate, gstRate, lineTotal }) => ({
    productId,
    qty,
    rate,
    gstRate,
    lineTotal,
  }));

  const updated = await tx.proformaInvoice.update({
    where: { id: input.pi.id },
    data: {
      notes,
      totalValue: input.totalValue,
      status: nextStatus,
      items: { create: itemCreates },
    },
    include: piInclude,
  });

  await writeAuditLogTx(tx, {
    tableName: "proforma_invoices",
    recordId: input.pi.id,
    action: "UPDATE",
    oldValue: {
      customerId: input.pi.customerId,
      totalValue: decimalToNumber(input.pi.totalValue),
      status: input.pi.status,
      itemCount: input.pi.items.length,
    },
    newValue: {
      customerId: updated.customerId,
      totalValue: input.totalValue,
      status: updated.status,
      itemCount: input.builtLines.length,
    },
    performedBy: input.performedById,
    companyId: input.companyId,
    reference: input.pi.piNo,
  });

  return updated;
}

async function bookInventoryForPi(
  tx: Prisma.TransactionClient,
  input: {
    companyId: string;
    warehouseId: string;
    piId: string;
    piNo: string;
    items: Array<{ productId: string; qty: number; serialTracking: boolean }>;
    performedById: string;
    /** When true, local projected stock is short — covered by another company after approval. */
    allowCrossCompanyShortfall?: boolean;
  },
) {
  // Booking is a projected reservation only (PRD C2). Physical / serial on-hand
  // is validated at dispatch; coverage was already checked via projection
  // inside the commercial dispatch window (incoming past max is ETA-only).
  for (const item of input.items) {
    const qty = item.serialTracking ? Math.ceil(item.qty) : item.qty;
    await tx.inventoryTransaction.create({
      data: {
        transactionType: InventoryTransactionType.BOOK,
        companyId: input.companyId,
        productId: item.productId,
        qty,
        fromWarehouseId: input.warehouseId,
        referenceType: "PROFORMA_INVOICE",
        referenceId: input.piId,
        notes: input.allowCrossCompanyShortfall
          ? `Booked for ${input.piNo} (cross-company shortfall approved)`
          : `Booked for ${input.piNo}`,
        createdById: input.performedById,
      },
    });
  }
}

export type BookingStockShortage = {
  productId: string;
  displayName: string;
  requiredQty: number;
  localProjectedAvailable: number;
  shortageQty: number;
  /** First date projected stock can cover required qty (may be after dispatch max). */
  earliestAvailableDate?: string | null;
  /** Calendar days from the check day until earliestAvailableDate. */
  daysUntilAvailable?: number | null;
};

export type BookingStockCoverage = {
  shortages: BookingStockShortage[];
  coveringCompanyCodes: string[];
  /** Feasible reservation start (YYYY-MM-DD) per product when locally coverable. */
  reservationStartByProduct: Map<string, string>;
};

/** Pure decision helper for booking stock + cross-company approval. */
export function resolveBookingStockDecision(input: {
  shortages: BookingStockShortage[];
  coveringCompanyCodes: string[];
  allowCrossCompanyShortfall: boolean;
}): "OK" | "NEED_APPROVAL" | "UNAVAILABLE" {
  if (input.shortages.length === 0) return "OK";
  if (input.coveringCompanyCodes.length === 0) return "UNAVAILABLE";
  if (input.allowCrossCompanyShortfall) return "OK";
  return "NEED_APPROVAL";
}

/**
 * Look-ahead end date for ETA messaging only. Allowance itself stays inside
 * the commercial dispatch window; this extends past max when incoming lots
 * arrive later so the error can say "stock expected in X days".
 */
export function resolveCoverageProjectionEndDate(
  dispatchMaxDate: string,
  pendingIncomingMaxDates: readonly (string | null | undefined)[],
): string {
  let end = dispatchMaxDate;
  for (const date of pendingIncomingMaxDates) {
    if (date && date > end) end = date;
  }
  return end;
}

/**
 * Booking-day net after request:
 * Physical − Reserved(dispatch-today + booked) − requestedQty + incoming_on_day
 * (those terms are already folded into projectedAvailableOnDay by the projection engine).
 */
export function bookingNetAvailableAfterRequest(
  projectedAvailableOnDay: number,
  requestedQty: number,
): number {
  return roundMoney(projectedAvailableOnDay - requestedQty);
}

/** True when booking would drive that day's net available below zero. */
export function isBookingStockInsufficient(netAfterRequest: number): boolean {
  return netAfterRequest < -1e-9;
}

/** Units still needed locally after counting only non-negative projected availability. */
export function bookingShortageQty(
  requiredQty: number,
  bestProjectedAvailable: number,
): number {
  return roundMoney(Math.max(0, requiredQty - Math.max(0, bestProjectedAvailable)));
}

/** Calendar-day gap between two YYYY-MM-DD values (to − from). */
export function calendarDaysBetween(fromDate: string, toDate: string): number {
  const from = Date.parse(`${fromDate}T00:00:00.000Z`);
  const to = Date.parse(`${toDate}T00:00:00.000Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) {
    throw new RangeError("Invalid date-only value for calendar day gap.");
  }
  return Math.round((to - from) / 86_400_000);
}

/** User-facing message when combined ISE+PCMV projected stock cannot cover a booking. */
export function formatInsufficientProjectedStockMessage(input: {
  product: string;
  shortage: number;
  earliestAvailableDate?: string | null;
  daysUntilAvailable?: number | null;
}): string {
  const base = `No stock available for ${input.product} across ISE and PCMV.`;
  const days = input.daysUntilAvailable;
  if (
    days != null &&
    days > 0 &&
    input.earliestAvailableDate
  ) {
    const dayLabel = days === 1 ? "day" : "days";
    return `${base} Stock expected in ${days} ${dayLabel} (${input.earliestAvailableDate}).`;
  }
  if (input.earliestAvailableDate) {
    return `${base} Stock expected on ${input.earliestAvailableDate}.`;
  }
  return `${base} Short by ${input.shortage}.`;
}

/** Projects staging warehouse — reserved for project dispatch, not sales booking. */
export const PROJECTS_WAREHOUSE_CODE = "JAL-PRJ";

/** Sales booking must ignore Projects WH stock (ISE JAL-PRJ and any same-code twin). */
export function isSalesBookingExcludedWarehouse(code: string | null | undefined): boolean {
  return (code ?? "").trim().toUpperCase() === PROJECTS_WAREHOUSE_CODE;
}

/**
 * Sum projected-available by date across warehouses/companies.
 * Used for the ISE + PCMV combined booking gate.
 */
export function mergeProjectedAvailableByDate(
  projections: readonly (readonly InventoryProjectionDay[])[],
): InventoryProjectionDay[] {
  const byDate = new Map<string, number>();
  for (const projection of projections) {
    for (const day of projection) {
      byDate.set(
        day.date,
        roundMoney(
          (byDate.get(day.date) ?? 0) + day.projectedAvailableQuantity,
        ),
      );
    }
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, projectedAvailableQuantity]) => ({
      date,
      openingQuantity: projectedAvailableQuantity,
      incomingQuantity: 0,
      outgoingQuantity: 0,
      netEventQuantity: 0,
      projectedAvailableQuantity,
      events: [],
    }));
}

function isBookingStockPairCompany(company: {
  code: string | null;
  name?: string | null;
}): boolean {
  const code = (company.code ?? "").trim().toUpperCase();
  if (code === ISE_COMPANY_CODE) return true;
  return isPcmCompany({
    id: "booking-pair",
    code: company.code ?? "",
    name: company.name ?? "",
  });
}

/**
 * Companies whose stock is pooled for booking availability: live ISE + PCMV.
 * Demo/practice PIs stay single-company.
 */
async function resolveBookingStockCompanyIds(
  prisma: PrismaClient,
  piCompanyId: string,
): Promise<Array<{ id: string; code: string }>> {
  const piCompany = await prisma.company.findUnique({
    where: { id: piCompanyId },
    select: { id: true, code: true, name: true, isPractice: true, isDemo: true },
  });
  if (!piCompany) return [{ id: piCompanyId, code: "" }];
  if (piCompany.isPractice || piCompany.isDemo) {
    return [{ id: piCompany.id, code: piCompany.code }];
  }

  const live = await prisma.company.findMany({
    where: { isPractice: false, isDemo: false },
    select: { id: true, code: true, name: true },
    orderBy: { code: "asc" },
  });

  const pair = live.filter(
    (company) =>
      company.id === piCompanyId || isBookingStockPairCompany(company),
  );
  if (pair.length === 0) {
    return [{ id: piCompany.id, code: piCompany.code }];
  }
  return pair.map((company) => ({ id: company.id, code: company.code }));
}

async function loadCombinedBookingProjection(
  prisma: PrismaClient,
  input: {
    companyIds: string[];
    productId: string;
    startDate: string;
    endDate: string;
  },
): Promise<InventoryProjectionDay[]> {
  if (input.companyIds.length === 0) return [];

  const warehouses = await prisma.warehouse.findMany({
    where: {
      companyId: { in: input.companyIds },
      isActive: true,
      // Projects WH is committed/staging stock — not available for sales booking.
      NOT: { code: PROJECTS_WAREHOUSE_CODE },
    },
    select: { id: true, companyId: true, code: true },
  });
  const salesWarehouses = warehouses.filter(
    (warehouse) => !isSalesBookingExcludedWarehouse(warehouse.code),
  );
  if (salesWarehouses.length === 0) return [];

  const projections = await Promise.all(
    salesWarehouses.map((warehouse) =>
      getInventoryProjection({
        companyId: warehouse.companyId,
        warehouseId: warehouse.id,
        productId: input.productId,
        startDate: input.startDate,
        endDate: input.endDate,
      }),
    ),
  );
  return mergeProjectedAvailableByDate(projections);
}

function projectionCoversBookingQty(
  projection: readonly InventoryProjectionDay[],
  requiredQty: number,
): { ok: true; reservationStart: string } | { ok: false; bestProjected: number } {
  const reservationStart = findFeasibleReservationStartDate(
    projection,
    requiredQty,
  );
  if (reservationStart) {
    const day = projection.find((row) => row.date === reservationStart);
    const netAfterRequest = bookingNetAvailableAfterRequest(
      day?.projectedAvailableQuantity ?? 0,
      requiredQty,
    );
    if (!isBookingStockInsufficient(netAfterRequest)) {
      return { ok: true, reservationStart };
    }
  }
  const bestProjected = projection.length
    ? Math.max(...projection.map((day) => day.projectedAvailableQuantity))
    : 0;
  return { ok: false, bestProjected };
}

/** Encode shortage details for API error parsing. */
export function encodeInsufficientProjectedStockError(
  shortage: BookingStockShortage,
): string {
  const earliest = shortage.earliestAvailableDate ?? "";
  const days =
    shortage.daysUntilAvailable == null ? "" : String(shortage.daysUntilAvailable);
  return `INSUFFICIENT_PROJECTED_STOCK|${shortage.displayName}|${shortage.shortageQty}|${earliest}|${days}`;
}

/** Parse encodeInsufficientProjectedStockError / legacy 3-part errors. */
export function parseInsufficientProjectedStockError(message: string): {
  product: string;
  shortage: number;
  earliestAvailableDate: string | null;
  daysUntilAvailable: number | null;
} | null {
  if (!message.startsWith("INSUFFICIENT_PROJECTED_STOCK|")) return null;
  const parts = message.split("|");
  const product = parts[1] ?? "";
  const shortage = Number(parts[2] ?? NaN);
  if (!product || !Number.isFinite(shortage)) return null;
  const earliestRaw = parts[3]?.trim() || "";
  const daysRaw = parts[4]?.trim() || "";
  const daysParsed = daysRaw === "" ? NaN : Number(daysRaw);
  return {
    product,
    shortage,
    earliestAvailableDate: earliestRaw || null,
    daysUntilAvailable: Number.isFinite(daysParsed) ? daysParsed : null,
  };
}

async function loadPendingIncomingMaxByProduct(
  prisma: PrismaClient,
  input: {
    companyIds: string[];
    /** When set, limits lots to this warehouse (single-company local path). */
    warehouseId?: string;
    productIds: string[];
    onOrAfterDate: string;
  },
): Promise<Map<string, string>> {
  if (input.productIds.length === 0 || input.companyIds.length === 0) {
    return new Map();
  }

  const lots = await prisma.inventoryLot.findMany({
    where: {
      companyId: { in: input.companyIds },
      ...(input.warehouseId
        ? { warehouseId: input.warehouseId }
        : {
            // Combined ETA look-ahead: ignore Projects WH incoming.
            warehouse: { code: { not: PROJECTS_WAREHOUSE_CODE } },
          }),
      productId: { in: input.productIds },
      status: LotStatus.INCOMING,
      expectedMaxDate: {
        gte: new Date(`${input.onOrAfterDate}T00:00:00.000Z`),
      },
    },
    select: {
      productId: true,
      expectedMaxDate: true,
      quantity: true,
      receivedQuantity: true,
      damagedQuantity: true,
    },
  });

  const latestByProduct = new Map<string, string>();
  for (const lot of lots) {
    if (!lot.expectedMaxDate) continue;
    const pending =
      Number(lot.quantity) -
      Number(lot.receivedQuantity) -
      Number(lot.damagedQuantity);
    if (pending <= 1e-9) continue;
    const date = lot.expectedMaxDate.toISOString().slice(0, 10);
    const existing = latestByProduct.get(lot.productId);
    if (!existing || date > existing) {
      latestByProduct.set(lot.productId, date);
    }
  }
  return latestByProduct;
}

async function assessBookingStockCoverage(
  prisma: PrismaClient,
  input: {
    companyId: string;
    warehouseId: string;
    quantitiesByProduct: Map<
      string,
      { qty: number; serialTracking: boolean; displayName: string }
    >;
    dispatchMinString: string;
    dispatchMaxString: string;
    /** Anchor for "stock expected in X days" (usually booking / today). */
    checkDateString?: string;
  },
): Promise<BookingStockCoverage> {
  const shortages: BookingStockShortage[] = [];
  const reservationStartByProduct = new Map<string, string>();
  const checkDate = input.checkDateString ?? input.dispatchMinString;
  const stockCompanies = await resolveBookingStockCompanyIds(
    prisma,
    input.companyId,
  );
  const stockCompanyIds = stockCompanies.map((company) => company.id);
  const sisterCompanyCodes = stockCompanies
    .filter((company) => company.id !== input.companyId)
    .map((company) => company.code)
    .filter(Boolean);

  const incomingMaxByProduct = await loadPendingIncomingMaxByProduct(prisma, {
    companyIds: stockCompanyIds,
    productIds: [...input.quantitiesByProduct.keys()],
    onOrAfterDate: input.dispatchMinString,
  });

  /** Products that local warehouse cannot cover but ISE+PCMV combined can. */
  const combinedCoveredProductIds = new Set<string>();

  for (const [productId, entry] of input.quantitiesByProduct) {
    // 1) Local selected-warehouse projection (commercial window only).
    const localProjection = await getInventoryProjection({
      companyId: input.companyId,
      warehouseId: input.warehouseId,
      productId,
      startDate: input.dispatchMinString,
      endDate: input.dispatchMaxString,
    });
    const localCover = projectionCoversBookingQty(localProjection, entry.qty);
    if (localCover.ok) {
      reservationStartByProduct.set(productId, localCover.reservationStart);
      continue;
    }

    // 2) Combined ISE + PCMV (all active warehouses) — Physical−Reserved+Incoming pooled.
    const combinedProjection = await loadCombinedBookingProjection(prisma, {
      companyIds: stockCompanyIds,
      productId,
      startDate: input.dispatchMinString,
      endDate: input.dispatchMaxString,
    });
    const combinedCover = projectionCoversBookingQty(
      combinedProjection,
      entry.qty,
    );

    if (combinedCover.ok) {
      combinedCoveredProductIds.add(productId);
      shortages.push({
        productId,
        displayName: entry.displayName,
        requiredQty: entry.qty,
        localProjectedAvailable: localCover.bestProjected,
        shortageQty: bookingShortageQty(entry.qty, localCover.bestProjected),
        earliestAvailableDate: null,
        daysUntilAvailable: null,
      });
      continue;
    }

    // 3) Combined still short — block; ETA may come from later incoming across both firms.
    const etaEnd = resolveCoverageProjectionEndDate(input.dispatchMaxString, [
      incomingMaxByProduct.get(productId),
    ]);
    let earliestAvailableDate: string | null = null;
    if (etaEnd > input.dispatchMaxString) {
      const etaProjection = await loadCombinedBookingProjection(prisma, {
        companyIds: stockCompanyIds,
        productId,
        startDate: input.dispatchMinString,
        endDate: etaEnd,
      });
      earliestAvailableDate = findEarliestAvailabilityDate(
        etaProjection,
        entry.qty,
      );
    } else {
      earliestAvailableDate = findEarliestAvailabilityDate(
        combinedProjection,
        entry.qty,
      );
    }

    const daysUntilAvailable =
      earliestAvailableDate && earliestAvailableDate > checkDate
        ? calendarDaysBetween(checkDate, earliestAvailableDate)
        : earliestAvailableDate
          ? 0
          : null;

    shortages.push({
      productId,
      displayName: entry.displayName,
      requiredQty: entry.qty,
      localProjectedAvailable: combinedCover.bestProjected,
      shortageQty: bookingShortageQty(entry.qty, combinedCover.bestProjected),
      earliestAvailableDate,
      daysUntilAvailable,
    });
  }

  if (shortages.length === 0) {
    return { shortages, coveringCompanyCodes: [], reservationStartByProduct };
  }

  // Sister coverage for approval only when every shortage is coverable by the
  // combined ISE+PCMV pool (not when combined itself is still short).
  const allShortagesCombinedCovered = shortages.every((line) =>
    combinedCoveredProductIds.has(line.productId),
  );
  const coveringCompanyCodes =
    allShortagesCombinedCovered && sisterCompanyCodes.length > 0
      ? sisterCompanyCodes
      : [];

  return { shortages, coveringCompanyCodes, reservationStartByProduct };
}

export async function listProformaInvoices(
  prisma: PrismaClient,
  companyId: string,
  filters: {
    q?: string;
    status?: ProformaInvoiceStatus;
    customerId?: string;
    salesUserId?: string;
    fromDate?: string;
    toDate?: string;
    outstandingOnly?: boolean;
  } & ListPaginationInput,
) {
  await clearExpiredDispatchTodayFlags(prisma, companyId);

  const fromDate = filters.fromDate ? parseBusinessDate(filters.fromDate) : undefined;
  const toDate = filters.toDate ? endOfBusinessDay(filters.toDate) : undefined;

  const where: Prisma.ProformaInvoiceWhereInput = {
    companyId,
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.customerId ? { customerId: filters.customerId } : {}),
    ...(filters.salesUserId ? { salesUserId: filters.salesUserId } : {}),
    ...(fromDate || toDate
      ? {
          piDate: {
            ...(fromDate ? { gte: fromDate } : {}),
            ...(toDate ? { lte: toDate } : {}),
          },
        }
      : {}),
    ...(filters.q
      ? {
          OR: [
            { piNo: { contains: filters.q, mode: "insensitive" } },
            { customer: { customerName: { contains: filters.q, mode: "insensitive" } } },
          ],
        }
      : {}),
  };

  const { page, pageSize, skip, take, unpaged } = resolveListPagination(filters);

  if (filters.outstandingOnly) {
    const leanRows = await prisma.proformaInvoice.findMany({
      where,
      select: {
        id: true,
        totalValue: true,
        createdAt: true,
        payments: { select: { amount: true } },
      },
      orderBy: { createdAt: "desc" },
    });
    const outstandingIds = leanRows
      .filter((row) => {
        const paid = roundMoney(
          row.payments.reduce((sum, payment) => sum + decimalToNumber(payment.amount), 0),
        );
        return calculateOutstanding(decimalToNumber(row.totalValue), paid) > 0;
      })
      .map((row) => row.id);

    const total = outstandingIds.length;
    const pageIds = unpaged ? outstandingIds : outstandingIds.slice(skip, skip + (take ?? total));
    if (pageIds.length === 0) {
      return toPaginatedList([], total, page, unpaged ? Math.max(total, 1) : pageSize);
    }

    const rows = await prisma.proformaInvoice.findMany({
      where: { id: { in: pageIds } },
      include: piInclude,
      orderBy: { createdAt: "desc" },
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const items = pageIds
      .map((id) => byId.get(id))
      .filter((row): row is NonNullable<typeof row> => Boolean(row))
      .map((row) => serializePi(row));
    return toPaginatedList(items, total, page, unpaged ? total : pageSize);
  }

  const [total, rows] = await Promise.all([
    prisma.proformaInvoice.count({ where }),
    prisma.proformaInvoice.findMany({
      where,
      include: piInclude,
      orderBy: { createdAt: "desc" },
      ...(unpaged ? {} : { skip, take }),
    }),
  ]);

  return toPaginatedList(
    rows.map((row) => serializePi(row)),
    total,
    page,
    unpaged ? total : pageSize,
  );
}

export async function getProformaInvoiceById(
  prisma: PrismaClient,
  companyId: string,
  piId: string,
) {
  await clearExpiredDispatchTodayFlags(prisma, companyId, piId);

  const pi = await prisma.proformaInvoice.findFirst({
    where: { id: piId, companyId },
    include: piInclude,
  });
  if (!pi) return null;

  const pendingApproval = await prisma.approvalRequest.findFirst({
    where: {
      moduleType: ApprovalModuleType.DISPATCH_TODAY,
      moduleId: pi.id,
      status: ApprovalRequestStatus.PENDING,
    },
    select: { id: true },
  });

  const plan = await prisma.piCrossCompanyTransferPlan.findFirst({
    where: {
      piId: pi.id,
      status: {
        in: [
          PiCrossCompanyTransferPlanStatus.PENDING,
          PiCrossCompanyTransferPlanStatus.APPROVED,
          PiCrossCompanyTransferPlanStatus.COMPLETED,
        ],
      },
    },
    include: {
      fromCompany: { select: { id: true, code: true, name: true } },
      toCompany: { select: { id: true, code: true, name: true } },
      approvedBy: { select: { id: true, name: true } },
      lines: {
        include: {
          product: { select: { id: true, displayName: true, serialTracking: true } },
          serials: {
            include: { serial: { select: { id: true, serialNumber: true } } },
          },
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  return serializePi(pi, {
    pendingDispatchTodayApproval: Boolean(pendingApproval),
    crossCompanyTransfer: plan
      ? {
          id: plan.id,
          status: plan.status,
          fromCompany: plan.fromCompany,
          toCompany: plan.toCompany,
          lines: plan.lines.map((line) => ({
            productId: line.productId,
            displayName: line.product.displayName,
            qty: decimalToNumber(line.qty),
            actualQty: decimalToNumber(line.actualQty),
            unitPurchaseCost: decimalToNumber(line.unitPurchaseCost),
            serials: line.serials.map((row) => ({
              serialId: row.serialId,
              serialNumber: row.serial.serialNumber,
              unitPurchaseCost: decimalToNumber(row.unitPurchaseCost),
            })),
          })),
          approvedBy: plan.approvedBy,
          approvedAt: plan.approvedAt?.toISOString() ?? null,
          inventoryTransferId: plan.inventoryTransferId,
          dispatchId: plan.dispatchId,
        }
      : null,
  });
}

export async function createProformaInvoice(
  prisma: PrismaClient,
  input: {
    companyId: string;
    customerId: string;
    salesUserId: string;
    warehouseId?: string;
    createdById: string;
    notes?: string;
    issue: boolean;
    lines: PiLineInput[];
  },
) {
  const customer = await prisma.customer.findUnique({
    where: { id: input.customerId },
  });
  if (!customer) throw new Error("CUSTOMER_NOT_FOUND");
  if (customer.status === "INACTIVE") throw new Error("CUSTOMER_INACTIVE");

  const company = await prisma.company.findUniqueOrThrow({
    where: { id: input.companyId },
  });

  const piDate = toDateOnly(new Date());
  const builtLines = await buildPiLines(prisma, {
    companyId: input.companyId,
    lines: input.lines,
    piDate,
  });
  const totalValue = roundMoney(builtLines.reduce((sum, line) => sum + line.lineTotal, 0));
  const piNo = await generateProformaInvoiceNumber(prisma, company.code, input.companyId, piDate);
  const status = input.issue ? ProformaInvoiceStatus.ISSUED : ProformaInvoiceStatus.DRAFT;

  return prisma.$transaction(async (tx) => {
    const pi = await tx.proformaInvoice.create({
      data: {
        piNo,
        companyId: input.companyId,
        customerId: input.customerId,
        salesUserId: input.salesUserId,
        warehouseId: input.warehouseId ?? null,
        status,
        piDate,
        totalValue,
        notes: input.notes,
        items: {
          create: builtLines,
        },
      },
      include: piInclude,
    });

    await writeAuditLogTx(tx, {
      tableName: "proforma_invoices",
      recordId: pi.id,
      action: "CREATE",
      newValue: { piNo: pi.piNo, status: pi.status },
      performedBy: input.createdById,
      companyId: input.companyId,
      reference: pi.piNo,
    });

    return serializePi(pi);
  });
}

export async function requestProformaInvoiceEdit(
  prisma: PrismaClient,
  input: {
    companyId: string;
    piId: string;
    requestedById: string;
    customerId?: string;
    notes?: string;
    issue?: boolean;
    lines: PiLineInput[];
    applyImmediately: boolean;
  },
) {
  const pi = await prisma.proformaInvoice.findFirst({
    where: { id: input.piId, companyId: input.companyId },
    include: {
      items: true,
      editRequests: {
        where: { status: PiEditRequestStatus.PENDING },
        take: 1,
      },
    },
  });
  if (!pi) throw new Error("NOT_FOUND");
  if (
    !canEditProformaInvoice({
      status: pi.status,
      hasPendingEdit: pi.editRequests.length > 0,
    })
  ) {
    throw new Error("INVALID_STATUS");
  }
  await assertNoInvoicedEarlyInvoice(prisma, pi.id);

  const proposedLines = await buildProposedPiEditLines(prisma, {
    companyId: input.companyId,
    lines: input.lines,
    piDate: pi.piDate,
  });
  const totalValue = roundMoney(proposedLines.reduce((sum, line) => sum + line.lineTotal, 0));

  if (
    piEditMatchesCurrent(
      pi,
      { notes: input.notes },
      proposedLines,
    )
  ) {
    throw new Error("NO_CHANGES");
  }

  const isPartialDispatchEdit = pi.status === ProformaInvoiceStatus.PARTIALLY_DISPATCHED;
  if (isPartialDispatchEdit) {
    // Fail fast: dispatched qty is a floor, and added qty needs stock to book.
    planPiEditLines(
      pi.items.map((item) => ({
        id: item.id,
        productId: item.productId,
        dispatchedQty: decimalToNumber(item.dispatchedQty),
      })),
      proposedLines,
    );
  }
  const freshBooking = await prepareFreshBookingForPiEdit(prisma, {
    companyId: input.companyId,
    pi,
    proposedLines,
  });

  // Swapping a product for another in the same interchange group needs no approval,
  // except on partially dispatched PIs, which always need approval.
  const applyNow =
    input.applyImmediately ||
    (!isPartialDispatchEdit &&
      (await isPiEditSameGroupSwapOnly(prisma, pi.items, proposedLines)));

  if (applyNow) {
    return prisma.$transaction(async (tx) => {
      await applyProformaInvoiceEditTx(tx, {
        companyId: input.companyId,
        pi,
        freshBooking,
        performedById: input.requestedById,
        notes: input.notes,
        issue: input.issue,
        builtLines: proposedLines,
        totalValue,
      });
      await clearPiCreditIfPaid(tx, {
        companyId: input.companyId,
        piId: pi.id,
        performedById: input.requestedById,
      });
      const refreshed = await tx.proformaInvoice.findFirstOrThrow({
        where: { id: pi.id },
        include: piInclude,
      });
      return { mode: "APPLIED" as const, pi: serializePi(refreshed) };
    });
  }

  return prisma.$transaction(async (tx) => {
    const editRequest = await tx.proformaInvoiceEditRequest.create({
      data: {
        companyId: input.companyId,
        piId: pi.id,
        proposedCustomerId: pi.customerId,
        proposedNotes: normalizePiNotes(input.notes),
        proposedIssue: Boolean(input.issue),
        proposedTotalValue: totalValue,
        proposedLines: proposedLines as unknown as Prisma.InputJsonValue,
        status: PiEditRequestStatus.PENDING,
        requestedById: input.requestedById,
      },
    });

    await tx.approvalRequest.create({
      data: {
        moduleType: ApprovalModuleType.PI_EDIT,
        moduleId: editRequest.id,
        requestedById: input.requestedById,
        status: ApprovalRequestStatus.PENDING,
        remarks: `PI edit for ${pi.piNo}`,
      },
    });

    await writeAuditLogTx(tx, {
      tableName: "proforma_invoice_edit_requests",
      recordId: editRequest.id,
      action: "CREATE",
      performedBy: input.requestedById,
      companyId: input.companyId,
      reference: pi.piNo,
      newValue: {
        proposedTotalValue: totalValue,
        proposedIssue: Boolean(input.issue),
        lineCount: proposedLines.length,
      },
    });

    await notifyPiEditApprovalNeeded(tx, {
      companyId: input.companyId,
      piNo: pi.piNo,
    });

    const refreshed = await tx.proformaInvoice.findFirstOrThrow({
      where: { id: pi.id },
      include: piInclude,
    });

    return { mode: "PENDING_APPROVAL" as const, pi: serializePi(refreshed) };
  });
}

export async function approveProformaInvoiceEdit(
  prisma: PrismaClient,
  input: {
    companyId: string;
    piId: string;
    approvedById: string;
    remarks?: string;
  },
) {
  const editRequest = await prisma.proformaInvoiceEditRequest.findFirst({
    where: {
      piId: input.piId,
      companyId: input.companyId,
      status: PiEditRequestStatus.PENDING,
    },
    include: {
      proformaInvoice: {
        include: { items: true },
      },
    },
    orderBy: { createdAt: "desc" },
  });
  if (!editRequest) throw new Error("NO_PENDING_EDIT");

  const pi = editRequest.proformaInvoice;
  if (
    !canEditProformaInvoice({
      status: pi.status,
    })
  ) {
    throw new Error("INVALID_STATUS");
  }

  const proposedLines = parseProposedPiEditLines(editRequest.proposedLines);
  const totalValue = roundMoney(proposedLines.reduce((sum, line) => sum + line.lineTotal, 0));
  const freshBooking = await prepareFreshBookingForPiEdit(prisma, {
    companyId: input.companyId,
    pi,
    proposedLines,
  });

  return prisma.$transaction(async (tx) => {
    await applyProformaInvoiceEditTx(tx, {
      companyId: input.companyId,
      pi,
      freshBooking,
      performedById: input.approvedById,
      notes: editRequest.proposedNotes,
      issue: editRequest.proposedIssue,
      builtLines: proposedLines,
      totalValue,
    });
    await clearPiCreditIfPaid(tx, {
      companyId: input.companyId,
      piId: pi.id,
      performedById: input.approvedById,
    });
    const refreshed = await tx.proformaInvoice.findFirstOrThrow({
      where: { id: pi.id },
      include: piInclude,
    });

    await tx.proformaInvoiceEditRequest.update({
      where: { id: editRequest.id },
      data: {
        status: PiEditRequestStatus.APPROVED,
        decidedById: input.approvedById,
        decidedAt: new Date(),
        decisionRemarks: input.remarks?.trim() || null,
      },
    });

    await tx.approvalRequest.updateMany({
      where: {
        moduleType: ApprovalModuleType.PI_EDIT,
        moduleId: editRequest.id,
        status: ApprovalRequestStatus.PENDING,
      },
      data: {
        status: ApprovalRequestStatus.APPROVED,
        approvedById: input.approvedById,
        remarks: input.remarks?.trim() || undefined,
      },
    });

    await writeAuditLogTx(tx, {
      tableName: "proforma_invoice_edit_requests",
      recordId: editRequest.id,
      action: "APPROVE",
      performedBy: input.approvedById,
      companyId: input.companyId,
      reference: pi.piNo,
      newValue: { status: PiEditRequestStatus.APPROVED },
    });

    await notifyPiEditDecided(tx, {
      salesUserId: pi.salesUserId,
      piNo: pi.piNo,
      approved: true,
    });

    return serializePi(refreshed);
  });
}

export async function rejectProformaInvoiceEdit(
  prisma: PrismaClient,
  input: {
    companyId: string;
    piId: string;
    rejectedById: string;
    reason: string;
  },
) {
  const editRequest = await prisma.proformaInvoiceEditRequest.findFirst({
    where: {
      piId: input.piId,
      companyId: input.companyId,
      status: PiEditRequestStatus.PENDING,
    },
    include: {
      proformaInvoice: { select: { piNo: true, salesUserId: true } },
    },
    orderBy: { createdAt: "desc" },
  });
  if (!editRequest) throw new Error("NO_PENDING_EDIT");

  return prisma.$transaction(async (tx) => {
    await tx.proformaInvoiceEditRequest.update({
      where: { id: editRequest.id },
      data: {
        status: PiEditRequestStatus.REJECTED,
        decidedById: input.rejectedById,
        decidedAt: new Date(),
        decisionRemarks: input.reason.trim(),
      },
    });

    await tx.approvalRequest.updateMany({
      where: {
        moduleType: ApprovalModuleType.PI_EDIT,
        moduleId: editRequest.id,
        status: ApprovalRequestStatus.PENDING,
      },
      data: {
        status: ApprovalRequestStatus.REJECTED,
        approvedById: input.rejectedById,
        remarks: input.reason.trim(),
      },
    });

    await writeAuditLogTx(tx, {
      tableName: "proforma_invoice_edit_requests",
      recordId: editRequest.id,
      action: "UPDATE",
      performedBy: input.rejectedById,
      companyId: input.companyId,
      reference: editRequest.proformaInvoice.piNo,
      newValue: { status: PiEditRequestStatus.REJECTED, reason: input.reason.trim() },
    });

    await notifyPiEditDecided(tx, {
      salesUserId: editRequest.proformaInvoice.salesUserId,
      piNo: editRequest.proformaInvoice.piNo,
      approved: false,
      reason: input.reason.trim(),
    });

    const refreshed = await tx.proformaInvoice.findFirstOrThrow({
      where: { id: input.piId },
      include: piInclude,
    });

    return serializePi(refreshed);
  });
}

export async function approveProformaInvoiceEditByRequestId(
  prisma: PrismaClient,
  input: {
    companyId: string;
    editRequestId: string;
    approvedById: string;
    remarks?: string;
  },
) {
  const editRequest = await prisma.proformaInvoiceEditRequest.findFirst({
    where: {
      id: input.editRequestId,
      companyId: input.companyId,
      status: PiEditRequestStatus.PENDING,
    },
  });
  if (!editRequest) throw new Error("NOT_FOUND");

  return approveProformaInvoiceEdit(prisma, {
    companyId: input.companyId,
    piId: editRequest.piId,
    approvedById: input.approvedById,
    remarks: input.remarks,
  });
}

export async function rejectProformaInvoiceEditByRequestId(
  prisma: PrismaClient,
  input: {
    companyId: string;
    editRequestId: string;
    rejectedById: string;
    reason: string;
  },
) {
  const editRequest = await prisma.proformaInvoiceEditRequest.findFirst({
    where: {
      id: input.editRequestId,
      companyId: input.companyId,
      status: PiEditRequestStatus.PENDING,
    },
  });
  if (!editRequest) throw new Error("NOT_FOUND");

  return rejectProformaInvoiceEdit(prisma, {
    companyId: input.companyId,
    piId: editRequest.piId,
    rejectedById: input.rejectedById,
    reason: input.reason,
  });
}

/** @deprecated Use requestProformaInvoiceEdit instead. */
export async function updateProformaInvoice(
  prisma: PrismaClient,
  input: {
    companyId: string;
    piId: string;
    performedById: string;
    customerId: string;
    notes?: string;
    issue?: boolean;
    lines: PiLineInput[];
    applyImmediately?: boolean;
  },
) {
  const result = await requestProformaInvoiceEdit(prisma, {
    companyId: input.companyId,
    piId: input.piId,
    requestedById: input.performedById,
    customerId: input.customerId,
    notes: input.notes,
    issue: input.issue,
    lines: input.lines,
    applyImmediately: input.applyImmediately ?? true,
  });
  return result.pi;
}

export async function createProformaFromQuotation(
  prisma: PrismaClient,
  input: {
    companyId: string;
    quotationId: string;
    warehouseId?: string;
    createdById: string;
    issue: boolean;
  },
) {
  const quotation = await prisma.quotation.findFirst({
    where: { id: input.quotationId, companyId: input.companyId },
    include: { items: true, company: true },
  });

  if (!quotation) throw new Error("NOT_FOUND");
  if (quotation.status !== QuotationStatus.SENT) throw new Error("INVALID_QUOTATION_STATUS");
  const quotationCustomer = await prisma.customer.findUnique({
    where: { id: quotation.customerId },
    select: { status: true },
  });
  if (quotationCustomer?.status === "INACTIVE") throw new Error("CUSTOMER_INACTIVE");

  const existingPi = await prisma.proformaInvoice.findUnique({
    where: { quotationId: quotation.id },
  });
  if (existingPi) throw new Error("ALREADY_CONVERTED");

  const hasPendingItems = quotation.items.some(
    (item) => item.approvalStatus === ItemApprovalStatus.PENDING,
  );
  if (hasPendingItems) throw new Error("PRICE_APPROVAL_REQUIRED");

  const piDate = toDateOnly(new Date());
  const piNo = await generateProformaInvoiceNumber(
    prisma,
    quotation.company.code,
    input.companyId,
    piDate,
  );
  const status = input.issue ? ProformaInvoiceStatus.ISSUED : ProformaInvoiceStatus.DRAFT;

  return prisma.$transaction(async (tx) => {
    const pi = await tx.proformaInvoice.create({
      data: {
        piNo,
        companyId: quotation.companyId,
        customerId: quotation.customerId,
        salesUserId: quotation.salesUserId,
        quotationId: quotation.id,
        warehouseId: input.warehouseId ?? null,
        status,
        piDate,
        totalValue: quotation.totalValue,
        notes: quotation.notes,
        deliveryTermMode: quotation.deliveryTermMode,
        bookingAllowed: quotation.bookingAllowed,
        requiredPaymentPercent: quotation.requiredPaymentPercent,
        dispatchMinDays: quotation.dispatchMinDays,
        dispatchMaxDays: quotation.dispatchMaxDays,
        deliveryTermNoteSnapshot: quotation.deliveryTermNoteSnapshot,
        items: {
          create: quotation.items.map((item) => ({
            productId: item.productId,
            qty: item.qty,
            rate: item.rate,
            gstRate: item.gstRate,
            lineTotal: item.lineTotal,
          })),
        },
      },
      include: piInclude,
    });

    await tx.quotation.update({
      where: { id: quotation.id },
      data: { status: QuotationStatus.CONVERTED },
    });

    await writeAuditLogTx(tx, {
      tableName: "proforma_invoices",
      recordId: pi.id,
      action: "CREATE",
      newValue: { piNo: pi.piNo, quotationId: quotation.id },
      performedBy: input.createdById,
      companyId: input.companyId,
      reference: pi.piNo,
    });

    await writeAuditLogTx(tx, {
      tableName: "quotations",
      recordId: quotation.id,
      action: "UPDATE",
      oldValue: { status: QuotationStatus.SENT },
      newValue: { status: QuotationStatus.CONVERTED },
      performedBy: input.createdById,
      companyId: input.companyId,
      reference: quotation.quotationNo,
    });

    return serializePi(pi);
  });
}

export async function issueProformaInvoice(
  prisma: PrismaClient,
  input: {
    companyId: string;
    piId: string;
    performedById: string;
  },
) {
  const pi = await prisma.proformaInvoice.findFirst({
    where: { id: input.piId, companyId: input.companyId },
  });
  if (!pi) throw new Error("NOT_FOUND");
  if (pi.status !== ProformaInvoiceStatus.DRAFT) throw new Error("INVALID_STATUS");

  return prisma.$transaction(async (tx) => {
    const updated = await tx.proformaInvoice.update({
      where: { id: pi.id },
      data: { status: ProformaInvoiceStatus.ISSUED },
      include: piInclude,
    });

    await writeAuditLogTx(tx, {
      tableName: "proforma_invoices",
      recordId: pi.id,
      action: "UPDATE",
      oldValue: { status: ProformaInvoiceStatus.DRAFT },
      newValue: { status: ProformaInvoiceStatus.ISSUED },
      performedBy: input.performedById,
      companyId: input.companyId,
      reference: pi.piNo,
    });

    return serializePi(updated);
  });
}

export async function recordPayment(
  prisma: PrismaClient,
  input: {
    companyId: string;
    piId: string;
    amount: number;
    paymentDate: Date;
    paymentMode: string;
    receivedInAccount: string;
    referenceNo: string;
    notes?: string;
    recordedById: string;
  },
) {
  if (input.amount <= 0) throw new Error("INVALID_AMOUNT");

  const pi = await prisma.proformaInvoice.findFirst({
    where: { id: input.piId, companyId: input.companyId },
    include: { payments: true },
  });
  if (!pi) throw new Error("NOT_FOUND");
  if (
    pi.status === ProformaInvoiceStatus.DRAFT ||
    pi.status === ProformaInvoiceStatus.CANCEL_PENDING ||
    pi.status === ProformaInvoiceStatus.CANCELLED
  ) {
    throw new Error("INVALID_STATUS");
  }

  const totalPaid = pi.payments.reduce(
    (sum, payment) => sum + decimalToNumber(payment.amount),
    0,
  );
  const outstanding = calculateOutstanding(decimalToNumber(pi.totalValue), totalPaid);
  if (input.amount > outstanding) throw new Error("PAYMENT_EXCEEDS_OUTSTANDING");

  return prisma.$transaction(async (tx) => {
    const payment = await tx.payment.create({
      data: {
        companyId: input.companyId,
        customerId: pi.customerId,
        proformaInvoiceId: pi.id,
        amount: input.amount,
        paymentDate: input.paymentDate,
        paymentMode: input.paymentMode as never,
        receivedInAccount: input.receivedInAccount as never,
        referenceNo: input.referenceNo,
        notes: input.notes,
        verificationStatus: "MANUAL_UNVERIFIED",
        recordedById: input.recordedById,
      },
    });

    await writeBankingAuditTx(tx, {
      eventType: BANKING_AUDIT_EVENTS.MANUAL_PAYMENT_CREATE,
      tableName: "payments",
      recordId: payment.id,
      action: "CREATE",
      newValue: {
        amount: input.amount,
        piNo: pi.piNo,
        verificationStatus: "MANUAL_UNVERIFIED",
      },
      performedBy: input.recordedById,
      companyId: input.companyId,
      reference: pi.piNo,
    });

    await clearPiCreditIfPaid(tx, {
      companyId: input.companyId,
      piId: pi.id,
      performedById: input.recordedById,
    });

    const updated = await tx.proformaInvoice.findUniqueOrThrow({
      where: { id: pi.id },
      include: piInclude,
    });

    return serializePi(updated);
  });
}

async function loadPiForPaymentMutation(
  prisma: PrismaClient,
  companyId: string,
  piId: string,
  paymentId: string,
) {
  const pi = await prisma.proformaInvoice.findFirst({
    where: { id: piId, companyId },
    include: { payments: true },
  });
  if (!pi) throw new Error("NOT_FOUND");
  if (
    pi.status === ProformaInvoiceStatus.DRAFT ||
    pi.status === ProformaInvoiceStatus.CANCEL_PENDING ||
    pi.status === ProformaInvoiceStatus.CANCELLED
  ) {
    throw new Error("INVALID_STATUS");
  }

  const payment = pi.payments.find((row) => row.id === paymentId);
  if (!payment) throw new Error("PAYMENT_NOT_FOUND");

  return { pi, payment };
}

export async function updatePayment(
  prisma: PrismaClient,
  input: {
    companyId: string;
    piId: string;
    paymentId: string;
    amount: number;
    paymentDate: Date;
    paymentMode: string;
    receivedInAccount: string;
    referenceNo: string;
    notes?: string;
    performedById: string;
  },
) {
  if (input.amount <= 0) throw new Error("INVALID_AMOUNT");

  const { pi, payment } = await loadPiForPaymentMutation(
    prisma,
    input.companyId,
    input.piId,
    input.paymentId,
  );

  if (payment.verificationStatus === "BANK_VERIFIED" || payment.bankTransactionId) {
    throw new Error("BANK_LINKED_EDIT_FORBIDDEN");
  }

  const totalPaid = pi.payments.reduce(
    (sum, row) => sum + decimalToNumber(row.amount),
    0,
  );
  const maxAmount = maxPaymentAmountOnEdit(
    decimalToNumber(pi.totalValue),
    totalPaid,
    decimalToNumber(payment.amount),
  );
  if (input.amount > maxAmount) throw new Error("PAYMENT_EXCEEDS_OUTSTANDING");

  return prisma.$transaction(async (tx) => {
    await tx.payment.update({
      where: { id: payment.id },
      data: {
        amount: input.amount,
        paymentDate: input.paymentDate,
        paymentMode: input.paymentMode as never,
        receivedInAccount: input.receivedInAccount as never,
        referenceNo: input.referenceNo,
        notes: input.notes,
      },
    });

    await writeAuditLogTx(tx, {
      tableName: "payments",
      recordId: payment.id,
      action: "UPDATE",
      oldValue: {
        amount: decimalToNumber(payment.amount),
        paymentDate: payment.paymentDate,
        paymentMode: payment.paymentMode,
        receivedInAccount: payment.receivedInAccount,
        referenceNo: payment.referenceNo,
        notes: payment.notes,
      },
      newValue: {
        amount: input.amount,
        paymentDate: input.paymentDate,
        paymentMode: input.paymentMode,
        receivedInAccount: input.receivedInAccount,
        referenceNo: input.referenceNo,
        notes: input.notes ?? null,
        piNo: pi.piNo,
      },
      performedBy: input.performedById,
      companyId: input.companyId,
      reference: pi.piNo,
    });

    await clearPiCreditIfPaid(tx, {
      companyId: input.companyId,
      piId: pi.id,
      performedById: input.performedById,
    });

    const updated = await tx.proformaInvoice.findUniqueOrThrow({
      where: { id: pi.id },
      include: piInclude,
    });

    return serializePi(updated);
  });
}

export async function deletePayment(
  prisma: PrismaClient,
  input: {
    companyId: string;
    piId: string;
    paymentId: string;
    performedById: string;
  },
) {
  const { pi, payment } = await loadPiForPaymentMutation(
    prisma,
    input.companyId,
    input.piId,
    input.paymentId,
  );

  if (payment.verificationStatus === "BANK_VERIFIED" || payment.bankTransactionId) {
    throw new Error("BANK_LINKED_DELETE_FORBIDDEN");
  }

  return prisma.$transaction(async (tx) => {
    await tx.payment.delete({ where: { id: payment.id } });

    await writeAuditLogTx(tx, {
      tableName: "payments",
      recordId: payment.id,
      action: "CANCEL",
      oldValue: {
        amount: decimalToNumber(payment.amount),
        paymentDate: payment.paymentDate,
        paymentMode: payment.paymentMode,
        receivedInAccount: payment.receivedInAccount,
        referenceNo: payment.referenceNo,
        notes: payment.notes,
        piNo: pi.piNo,
      },
      performedBy: input.performedById,
      companyId: input.companyId,
      reference: pi.piNo,
    });

    const updated = await tx.proformaInvoice.findUniqueOrThrow({
      where: { id: pi.id },
      include: piInclude,
    });

    return serializePi(updated);
  });
}

const bookingPiInclude = {
  payments: { select: { amount: true } },
  items: { include: { product: { include: { category: true } } } },
  quotation: {
    select: {
      deliveryTermMode: true,
      bookingAllowed: true,
      requiredPaymentPercent: true,
      dispatchMinDays: true,
      dispatchMaxDays: true,
    },
  },
} as const;

type BookingPiRecord = Prisma.ProformaInvoiceGetPayload<{
  include: typeof bookingPiInclude;
}>;

function resolvePiBookingRequirement(pi: BookingPiRecord) {
  return resolveBookingRequirement(
    {
      deliveryTermMode: pi.deliveryTermMode,
      bookingAllowed: pi.bookingAllowed,
      requiredPaymentPercent:
        pi.requiredPaymentPercent == null
          ? null
          : decimalToNumber(pi.requiredPaymentPercent),
    },
    pi.quotation
      ? {
          deliveryTermMode: pi.quotation.deliveryTermMode,
          bookingAllowed: pi.quotation.bookingAllowed,
          requiredPaymentPercent:
            pi.quotation.requiredPaymentPercent == null
              ? null
              : decimalToNumber(pi.quotation.requiredPaymentPercent),
        }
      : null,
  );
}

/** Reserve stock and mark the PI BOOKED. Used for direct booking and legacy approvals. */
async function completePiStockBooking(
  prisma: PrismaClient,
  input: {
    companyId: string;
    pi: BookingPiRecord;
    warehouseId: string;
    performedById: string;
    requiredPaymentPercent: number;
    auditAction: "UPDATE" | "APPROVE";
    remarks?: string;
    completePendingApproval?: boolean;
    /** Manager approval may rely on available stock in other companies. */
    allowCrossCompanyShortfall?: boolean;
  },
) {
  const { pi, warehouseId } = input;
  const bookingDate = new Date();
  const bookingDateString = bookingDate.toISOString().slice(0, 10);
  const mode = pi.deliveryTermMode ?? pi.quotation?.deliveryTermMode ?? null;
  const minDays =
    mode === "READY_STOCK"
      ? 0
      : (pi.dispatchMinDays ?? pi.quotation?.dispatchMinDays ?? 0);
  const maxDays =
    mode === "READY_STOCK"
      ? 0
      : (pi.dispatchMaxDays ?? pi.quotation?.dispatchMaxDays ?? minDays);
  const workingDays = createWorkingDaysService(prisma);
  const [dispatchMinString, dispatchMaxString] = await Promise.all([
    workingDays.getNextWorkingDate(
      input.companyId,
      warehouseId,
      addCalendarDays(bookingDateString, minDays),
    ),
    workingDays.getNextWorkingDate(
      input.companyId,
      warehouseId,
      addCalendarDays(bookingDateString, maxDays),
    ),
  ]);
  const fulfillmentLines = await explodeItemsForFulfillment(
    prisma,
    pi.items.map((item) => ({
      productId: item.productId,
      qty: decimalToNumber(item.qty),
      serialTracking: item.product.serialTracking,
      displayName: item.product.displayName,
      categoryName: item.product.category.name,
    })),
  );
  const quantitiesByProduct = mergeFulfillmentQuantities(fulfillmentLines);

  const coverage = await assessBookingStockCoverage(prisma, {
    companyId: input.companyId,
    warehouseId,
    quantitiesByProduct,
    dispatchMinString,
    dispatchMaxString,
    checkDateString: bookingDateString,
  });
  const decision = resolveBookingStockDecision({
    shortages: coverage.shortages,
    coveringCompanyCodes: coverage.coveringCompanyCodes,
    allowCrossCompanyShortfall: Boolean(input.allowCrossCompanyShortfall),
  });

  if (decision === "UNAVAILABLE") {
    throw new Error(encodeInsufficientProjectedStockError(coverage.shortages[0]!));
  }
  if (decision === "NEED_APPROVAL") {
    throw new Error(
      `CROSS_COMPANY_BOOKING_APPROVAL_REQUIRED|${coverage.coveringCompanyCodes.join(",")}`,
    );
  }

  const usingCrossCompanyShortfall = coverage.shortages.length > 0;

  // Reservation starts stay inside the commercial dispatch window.
  const reservationStarts = [...coverage.reservationStartByProduct.values()];
  const effectiveDispatchMinString = reservationStarts.length
    ? reservationStarts.reduce((a, b) => (a < b ? a : b))
    : dispatchMinString;
  const effectiveDispatchMaxString = dispatchMaxString;
  const effectiveDispatchMinDate = new Date(
    `${effectiveDispatchMinString}T00:00:00.000Z`,
  );
  const effectiveDispatchMaxDate = new Date(
    `${effectiveDispatchMaxString}T00:00:00.000Z`,
  );

  return prisma.$transaction(async (tx) => {
    await bookInventoryForPi(tx, {
      companyId: input.companyId,
      warehouseId,
      piId: pi.id,
      piNo: pi.piNo,
      items: [...quantitiesByProduct.entries()].map(([productId, entry]) => ({
        productId,
        qty: entry.qty,
        serialTracking: entry.serialTracking,
      })),
      performedById: input.performedById,
      allowCrossCompanyShortfall: usingCrossCompanyShortfall,
    });

    for (const [productId, entry] of quantitiesByProduct) {
      const reservationStart =
        coverage.reservationStartByProduct.get(productId) ?? dispatchMinString;
      const reservationEnd =
        reservationStart > dispatchMaxString
          ? reservationStart
          : dispatchMaxString;
      await createEvent(tx, {
        companyId: input.companyId,
        warehouseId,
        productId,
        eventType: InventoryEventType.BOOKING_RESERVATION,
        quantity: entry.qty,
        effectiveDate: bookingDate,
        expectedMinDate: new Date(`${reservationStart}T00:00:00.000Z`),
        expectedMaxDate: new Date(`${reservationEnd}T00:00:00.000Z`),
        sourceType: "PROFORMA_INVOICE",
        sourceId: pi.id,
        sourceNumber: pi.piNo,
        notes: usingCrossCompanyShortfall
          ? `Reserved for ${pi.piNo} (incl. cross-company cover from ${coverage.coveringCompanyCodes.join(", ")})`
          : `Reserved for ${pi.piNo}`,
        createdById: input.performedById,
      });
    }

    const updated = await tx.proformaInvoice.update({
      where: { id: pi.id },
      data: {
        status: ProformaInvoiceStatus.BOOKED,
        warehouseId,
        bookedAt: bookingDate,
        bookedById: input.performedById,
        requiredPaymentPercent: input.requiredPaymentPercent,
        requiredDispatchMinDate: effectiveDispatchMinDate,
        requiredDispatchMaxDate: effectiveDispatchMaxDate,
      },
      include: piInclude,
    });

    if (input.completePendingApproval) {
      await tx.approvalRequest.updateMany({
        where: {
          moduleType: ApprovalModuleType.BOOKING,
          moduleId: pi.id,
          status: ApprovalRequestStatus.PENDING,
        },
        data: {
          status: ApprovalRequestStatus.APPROVED,
          approvedById: input.performedById,
          remarks: input.remarks,
        },
      });
    }

    await writeAuditLogTx(tx, {
      tableName: "proforma_invoices",
      recordId: pi.id,
      action: input.auditAction,
      newValue: {
        status: ProformaInvoiceStatus.BOOKED,
        ...(usingCrossCompanyShortfall
          ? { crossCompanyCoverFrom: coverage.coveringCompanyCodes }
          : {}),
      },
      performedBy: input.performedById,
      companyId: input.companyId,
      reference: pi.piNo,
    });

    await notifyBookingCreated(tx, {
      salesUserId: pi.salesUserId,
      piNo: pi.piNo,
    });

    return serializePi(updated);
  });
}

async function submitCrossCompanyBookingForApproval(
  prisma: PrismaClient,
  input: {
    companyId: string;
    pi: BookingPiRecord;
    warehouseId: string;
    requestedById: string;
    coveringCompanyCodes: string[];
    shortages: BookingStockShortage[];
  },
) {
  const shortageSummary = input.shortages
    .map((row) => `${row.displayName} short ${row.shortageQty}`)
    .join("; ");
  const remarks =
    `Local stock short during dispatch window (${shortageSummary}). ` +
    `Coverable from ${input.coveringCompanyCodes.join(", ")}.`;

  return prisma.$transaction(async (tx) => {
    const updated = await tx.proformaInvoice.update({
      where: { id: input.pi.id },
      data: {
        status: ProformaInvoiceStatus.PENDING_BOOKING,
        warehouseId: input.warehouseId,
      },
      include: piInclude,
    });

    await tx.approvalRequest.create({
      data: {
        moduleType: ApprovalModuleType.BOOKING,
        moduleId: input.pi.id,
        requestedById: input.requestedById,
        status: ApprovalRequestStatus.PENDING,
        remarks,
      },
    });

    await writeAuditLogTx(tx, {
      tableName: "proforma_invoices",
      recordId: input.pi.id,
      action: "UPDATE",
      oldValue: { status: ProformaInvoiceStatus.ISSUED },
      newValue: {
        status: ProformaInvoiceStatus.PENDING_BOOKING,
        crossCompanyCoverFrom: input.coveringCompanyCodes,
      },
      performedBy: input.requestedById,
      companyId: input.companyId,
      reference: input.pi.piNo,
    });

    await notifyBookingApprovalNeeded(tx, {
      companyId: input.companyId,
      piNo: input.pi.piNo,
      coveringCompanyCodes: input.coveringCompanyCodes,
    });

    return serializePi(updated);
  });
}

export async function requestBooking(
  prisma: PrismaClient,
  input: {
    companyId: string;
    piId: string;
    warehouseId: string;
    requestedById: string;
  },
) {
  const pi = await prisma.proformaInvoice.findFirst({
    where: { id: input.piId, companyId: input.companyId },
    include: bookingPiInclude,
  });
  if (!pi) throw new Error("NOT_FOUND");
  if (pi.status !== ProformaInvoiceStatus.ISSUED) throw new Error("INVALID_STATUS");

  await assertCustomerCreditClear(prisma, {
    companyId: input.companyId,
    customerId: pi.customerId,
  });

  const totalPaid = pi.payments.reduce(
    (sum, payment) => sum + decimalToNumber(payment.amount),
    0,
  );
  const requirement = resolvePiBookingRequirement(pi);
  if (!requirement.allowed) {
    throw new Error("BOOKING_NOT_ALLOWED");
  }
  if (
    !canRequestBooking(decimalToNumber(pi.totalValue), totalPaid, requirement, {
      hasApprovedCredit: hasApprovedPiCredit(pi.creditStatus),
    })
  ) {
    throw new Error("ADVANCE_NOT_MET");
  }

  const warehouse = await prisma.warehouse.findFirst({
    where: { id: input.warehouseId, companyId: input.companyId, isActive: true },
  });
  if (!warehouse) throw new Error("WAREHOUSE_NOT_FOUND");
  if (isSalesBookingExcludedWarehouse(warehouse.code)) {
    throw new Error("PROJECTS_WAREHOUSE_NOT_BOOKABLE");
  }

  try {
    // Local projected stock sufficient — book immediately.
    return await completePiStockBooking(prisma, {
      companyId: input.companyId,
      pi,
      warehouseId: input.warehouseId,
      performedById: input.requestedById,
      requiredPaymentPercent: requirement.requiredPaymentPercent,
      auditAction: "UPDATE",
      allowCrossCompanyShortfall: false,
    });
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !error.message.startsWith("CROSS_COMPANY_BOOKING_APPROVAL_REQUIRED|")
    ) {
      throw error;
    }

    const coveringCompanyCodes = error.message
      .slice("CROSS_COMPANY_BOOKING_APPROVAL_REQUIRED|".length)
      .split(",")
      .map((code) => code.trim())
      .filter(Boolean);

    // Re-assess for shortage details used in the approval remark.
    const bookingDateString = new Date().toISOString().slice(0, 10);
    const mode = pi.deliveryTermMode ?? pi.quotation?.deliveryTermMode ?? null;
    const minDays =
      mode === "READY_STOCK"
        ? 0
        : (pi.dispatchMinDays ?? pi.quotation?.dispatchMinDays ?? 0);
    const maxDays =
      mode === "READY_STOCK"
        ? 0
        : (pi.dispatchMaxDays ?? pi.quotation?.dispatchMaxDays ?? minDays);
    const workingDays = createWorkingDaysService(prisma);
    const [dispatchMinString, dispatchMaxString] = await Promise.all([
      workingDays.getNextWorkingDate(
        input.companyId,
        input.warehouseId,
        addCalendarDays(bookingDateString, minDays),
      ),
      workingDays.getNextWorkingDate(
        input.companyId,
        input.warehouseId,
        addCalendarDays(bookingDateString, maxDays),
      ),
    ]);
    const fulfillmentLines = await explodeItemsForFulfillment(
      prisma,
      pi.items.map((item) => ({
        productId: item.productId,
        qty: decimalToNumber(item.qty),
        serialTracking: item.product.serialTracking,
        displayName: item.product.displayName,
        categoryName: item.product.category.name,
      })),
    );
    const quantitiesByProduct = mergeFulfillmentQuantities(fulfillmentLines);
    const coverage = await assessBookingStockCoverage(prisma, {
      companyId: input.companyId,
      warehouseId: input.warehouseId,
      quantitiesByProduct,
      dispatchMinString,
      dispatchMaxString,
      checkDateString: bookingDateString,
    });

    return submitCrossCompanyBookingForApproval(prisma, {
      companyId: input.companyId,
      pi,
      warehouseId: input.warehouseId,
      requestedById: input.requestedById,
      coveringCompanyCodes:
        coveringCompanyCodes.length > 0
          ? coveringCompanyCodes
          : coverage.coveringCompanyCodes,
      shortages: coverage.shortages,
    });
  }
}

export async function approveBooking(
  prisma: PrismaClient,
  input: {
    companyId: string;
    piId: string;
    approvedById: string;
    remarks?: string;
  },
) {
  const pi = await prisma.proformaInvoice.findFirst({
    where: { id: input.piId, companyId: input.companyId },
    include: bookingPiInclude,
  });
  if (!pi) throw new Error("NOT_FOUND");
  if (pi.status !== ProformaInvoiceStatus.PENDING_BOOKING) throw new Error("INVALID_STATUS");
  if (!pi.warehouseId) throw new Error("WAREHOUSE_REQUIRED");

  const requirement = resolvePiBookingRequirement(pi);
  if (!requirement.allowed) throw new Error("BOOKING_NOT_ALLOWED");
  const totalPaid = pi.payments.reduce(
    (sum, payment) => sum + decimalToNumber(payment.amount),
    0,
  );
  if (
    !canRequestBooking(decimalToNumber(pi.totalValue), totalPaid, requirement, {
      hasApprovedCredit: hasApprovedPiCredit(pi.creditStatus),
    })
  ) {
    throw new Error("ADVANCE_NOT_MET");
  }

  return completePiStockBooking(prisma, {
    companyId: input.companyId,
    pi,
    warehouseId: pi.warehouseId,
    performedById: input.approvedById,
    requiredPaymentPercent: requirement.requiredPaymentPercent,
    auditAction: "APPROVE",
    remarks: input.remarks,
    completePendingApproval: true,
    allowCrossCompanyShortfall: true,
  });
}

export async function rejectBooking(
  prisma: PrismaClient,
  input: {
    companyId: string;
    piId: string;
    rejectedById: string;
    reason: string;
  },
) {
  const pi = await prisma.proformaInvoice.findFirst({
    where: { id: input.piId, companyId: input.companyId },
  });
  if (!pi) throw new Error("NOT_FOUND");
  if (pi.status !== ProformaInvoiceStatus.PENDING_BOOKING) throw new Error("INVALID_STATUS");

  const pending = await prisma.approvalRequest.findFirst({
    where: {
      moduleType: ApprovalModuleType.BOOKING,
      moduleId: pi.id,
      status: ApprovalRequestStatus.PENDING,
    },
  });
  if (!pending) throw new Error("NO_PENDING_APPROVAL");

  return prisma.$transaction(async (tx) => {
    const updated = await tx.proformaInvoice.update({
      where: { id: pi.id },
      data: { status: ProformaInvoiceStatus.ISSUED },
      include: piInclude,
    });

    await tx.approvalRequest.update({
      where: { id: pending.id },
      data: {
        status: ApprovalRequestStatus.REJECTED,
        approvedById: input.rejectedById,
        remarks: input.reason,
      },
    });

    await writeAuditLogTx(tx, {
      tableName: "proforma_invoices",
      recordId: pi.id,
      action: "UPDATE",
      oldValue: { status: ProformaInvoiceStatus.PENDING_BOOKING },
      newValue: {
        status: ProformaInvoiceStatus.ISSUED,
        decision: "REJECTED",
        reason: input.reason,
      },
      performedBy: input.rejectedById,
      companyId: input.companyId,
      reference: pi.piNo,
    });

    return serializePi(updated);
  });
}

export async function countBookedOrders(prisma: PrismaClient, companyId: string) {
  return prisma.proformaInvoice.count({
    where: { companyId, status: ProformaInvoiceStatus.BOOKED },
  });
}

export async function countPendingBookingApprovals(
  prisma: PrismaClient,
  companyId: string,
) {
  return prisma.proformaInvoice.count({
    where: { companyId, status: ProformaInvoiceStatus.PENDING_BOOKING },
  });
}

export async function countPendingPayments(prisma: PrismaClient, companyId: string) {
  const openPis = await prisma.proformaInvoice.findMany({
    where: {
      companyId,
      status: {
        in: [
          ProformaInvoiceStatus.ISSUED,
          ProformaInvoiceStatus.PENDING_BOOKING,
          ProformaInvoiceStatus.BOOKED,
          ProformaInvoiceStatus.PARTIALLY_DISPATCHED,
          ProformaInvoiceStatus.CLOSED_PARTIAL,
        ],
      },
    },
    include: { payments: true },
  });

  return openPis.filter((pi) => {
    const totalPaid = pi.payments.reduce(
      (sum, payment) => sum + decimalToNumber(payment.amount),
      0,
    );
    return totalPaid < decimalToNumber(pi.totalValue);
  }).length;
}

function activeProformaInvoiceStatusFilter(): Prisma.EnumProformaInvoiceStatusFilter {
  return {
    notIn: [
      ProformaInvoiceStatus.DRAFT,
      ProformaInvoiceStatus.CANCEL_PENDING,
      ProformaInvoiceStatus.CANCELLED,
    ],
  };
}

/** Customer IDs with total PI outstanding > 0 for the company (same rules as list metrics). */
export async function listCustomerIdsWithOutstanding(
  prisma: PrismaClient,
  companyId: string,
): Promise<string[]> {
  const pis = await prisma.proformaInvoice.findMany({
    where: {
      companyId,
      status: activeProformaInvoiceStatusFilter(),
    },
    select: {
      customerId: true,
      totalValue: true,
      payments: { select: { amount: true } },
    },
  });

  const outstandingByCustomer = new Map<string, number>();
  for (const pi of pis) {
    const totalValue = decimalToNumber(pi.totalValue);
    const totalPaid = pi.payments.reduce(
      (sum, payment) => sum + decimalToNumber(payment.amount),
      0,
    );
    const outstanding = calculateOutstanding(totalValue, totalPaid);
    if (outstanding <= 0) continue;
    outstandingByCustomer.set(
      pi.customerId,
      roundMoney((outstandingByCustomer.get(pi.customerId) ?? 0) + outstanding),
    );
  }

  return [...outstandingByCustomer.entries()]
    .filter(([, value]) => value > 0)
    .map(([customerId]) => customerId);
}

export async function getCustomerPiMetrics(
  prisma: PrismaClient,
  companyId: string,
  customerId: string,
) {
  const pis = await prisma.proformaInvoice.findMany({
    where: {
      companyId,
      customerId,
      status: activeProformaInvoiceStatusFilter(),
    },
    include: { payments: true },
  });

  let outstandingValue = 0;
  let openPiCount = 0;

  for (const pi of pis) {
    const totalValue = decimalToNumber(pi.totalValue);
    const totalPaid = pi.payments.reduce(
      (sum, payment) => sum + decimalToNumber(payment.amount),
      0,
    );
    const outstanding = calculateOutstanding(totalValue, totalPaid);
    outstandingValue += outstanding;
    if (outstanding > 0) openPiCount += 1;
  }

  return {
    outstandingValue: roundMoney(outstandingValue),
    openPiCount,
  };
}

export async function getProformaInvoiceRecord(
  prisma: PrismaClient,
  companyId: string,
  piId: string,
): Promise<ProformaInvoiceRecord | null> {
  return prisma.proformaInvoice.findFirst({
    where: { id: piId, companyId },
    include: piInclude,
  });
}

type DispatchTodayDraftInput = {
  vehicleNo?: string;
  driverName?: string;
  receiverName?: string;
  receiverMobile?: string;
  notes?: string;
  plannedLines?: DispatchTodayPlannedLineInput[];
};

function draftFieldsFromInput(draft?: DispatchTodayDraftInput) {
  if (!draft) return {};
  return {
    ...(draft.vehicleNo !== undefined
      ? { dispatchDraftVehicleNo: draft.vehicleNo || null }
      : {}),
    ...(draft.driverName !== undefined
      ? { dispatchDraftDriverName: draft.driverName || null }
      : {}),
    ...(draft.receiverName !== undefined
      ? { dispatchDraftReceiverName: draft.receiverName || null }
      : {}),
    ...(draft.receiverMobile !== undefined
      ? { dispatchDraftReceiverMobile: draft.receiverMobile || null }
      : {}),
    ...(draft.notes !== undefined ? { dispatchDraftNotes: draft.notes || null } : {}),
  };
}

export async function clearExpiredDispatchTodayFlags(
  prisma: PrismaClient | Prisma.TransactionClient,
  companyId: string,
  piId?: string,
) {
  const expired = await prisma.proformaInvoice.findMany({
    where: {
      companyId,
      ...(piId ? { id: piId } : {}),
      ...dispatchTodayExpiredWhere(),
      status: {
        in: [ProformaInvoiceStatus.BOOKED, ProformaInvoiceStatus.PARTIALLY_DISPATCHED],
      },
    },
    select: { id: true },
  });
  if (expired.length === 0) return;

  const expiredIds = expired.map((row) => row.id);
  await withdrawPendingEarlyInvoices(prisma, {
    piIds: expiredIds,
    reason: "Dispatch today expired before the invoice was recorded",
  });
  await prisma.proformaInvoiceItem.updateMany({
    where: { piId: { in: expiredIds } },
    data: { dispatchTodayPlannedQty: null },
  });
  await prisma.proformaInvoice.updateMany({
    where: { id: { in: expiredIds } },
    data: {
      dispatchTodayDate: null,
      dispatchTodayMarkedAt: null,
      dispatchTodayMarkedById: null,
    },
  });
}

async function pullBookingReservationToToday(
  tx: Prisma.TransactionClient,
  input: {
    companyId: string;
    piId: string;
    today: Date;
    updatedById: string;
  },
) {
  await tx.inventoryEvent.updateMany({
    where: {
      companyId: input.companyId,
      sourceType: "PROFORMA_INVOICE",
      sourceId: input.piId,
      eventType: InventoryEventType.BOOKING_RESERVATION,
      status: InventoryEventStatus.ACTIVE,
    },
    data: {
      expectedMinDate: input.today,
      expectedMaxDate: input.today,
      updatedById: input.updatedById,
    },
  });
}

export async function restoreBookingReservationDates(
  tx: Prisma.TransactionClient,
  input: {
    companyId: string;
    piId: string;
    minDate: Date | null;
    maxDate: Date | null;
    updatedById: string;
  },
) {
  if (!input.minDate || !input.maxDate) return;
  await tx.inventoryEvent.updateMany({
    where: {
      companyId: input.companyId,
      sourceType: "PROFORMA_INVOICE",
      sourceId: input.piId,
      eventType: InventoryEventType.BOOKING_RESERVATION,
      status: InventoryEventStatus.ACTIVE,
    },
    data: {
      expectedMinDate: input.minDate,
      expectedMaxDate: input.maxDate,
      updatedById: input.updatedById,
    },
  });
}

async function cancelOpenCrossCompanyPlansForPi(
  tx: Prisma.TransactionClient,
  input: {
    piId: string;
    performedById: string;
    reason: string;
  },
) {
  const openPlans = await tx.piCrossCompanyTransferPlan.findMany({
    where: {
      piId: input.piId,
      status: {
        in: [
          PiCrossCompanyTransferPlanStatus.PENDING,
          PiCrossCompanyTransferPlanStatus.APPROVED,
        ],
      },
    },
    select: { id: true },
  });

  if (!openPlans.length) return;

  await tx.piCrossCompanyTransferPlan.updateMany({
    where: { id: { in: openPlans.map((row) => row.id) } },
    data: {
      status: PiCrossCompanyTransferPlanStatus.REJECTED,
      rejectionReason: input.reason,
    },
  });
  await tx.approvalRequest.updateMany({
    where: {
      moduleType: ApprovalModuleType.CROSS_COMPANY_TRANSFER,
      moduleId: { in: openPlans.map((row) => row.id) },
      status: ApprovalRequestStatus.PENDING,
    },
    data: {
      status: ApprovalRequestStatus.REJECTED,
      approvedById: input.performedById,
      remarks: input.reason,
    },
  });
}

async function activateDispatchToday(
  tx: Prisma.TransactionClient,
  input: {
    companyId: string;
    piId: string;
    piNo: string;
    markedById: string;
    draft?: DispatchTodayDraftInput;
  },
) {
  const today = toDateOnly(new Date());
  await pullBookingReservationToToday(tx, {
    companyId: input.companyId,
    piId: input.piId,
    today,
    updatedById: input.markedById,
  });

  const current = await tx.proformaInvoice.findUniqueOrThrow({
    where: { id: input.piId },
    select: { dispatchQueuedAt: true, dispatchQueuedById: true },
  });

  const updated = await tx.proformaInvoice.update({
    where: { id: input.piId },
    data: {
      dispatchTodayDate: today,
      dispatchTodayMarkedAt: new Date(),
      dispatchTodayMarkedById: input.markedById,
      ...(current.dispatchQueuedAt
        ? {}
        : {
            dispatchQueuedAt: new Date(),
            dispatchQueuedById: input.markedById,
          }),
      ...draftFieldsFromInput(input.draft),
    },
    include: piInclude,
  });

  await tx.approvalRequest.updateMany({
    where: {
      moduleType: ApprovalModuleType.DISPATCH_TODAY,
      moduleId: input.piId,
      status: ApprovalRequestStatus.PENDING,
    },
    data: {
      status: ApprovalRequestStatus.APPROVED,
      approvedById: input.markedById,
    },
  });

  await writeAuditLogTx(tx, {
    tableName: "proforma_invoices",
    recordId: input.piId,
    action: "UPDATE",
    newValue: { dispatchTodayDate: today.toISOString().slice(0, 10) },
    performedBy: input.markedById,
    companyId: input.companyId,
    reference: input.piNo,
  });

  await notifyWarehouseDispatchToday(tx, {
    companyId: input.companyId,
    piNo: input.piNo,
  });

  return updated;
}

/**
 * Sales marks PI for dispatch today. If committed min date is still in the
 * future and/or PI-company stock is short, always creates a single pending
 * DISPATCH_TODAY approval (covering early dispatch and/or stock transfer)
 * — including for managers/admins. Dispatch panel only after approval.
 * When neither gate applies, activates immediately.
 */
export async function markDispatchToday(
  prisma: PrismaClient,
  input: {
    companyId: string;
    piId: string;
    markedById: string;
    confirmEarly?: boolean;
    confirmCrossCompany?: boolean;
    fromCompanyId?: string;
    draft?: DispatchTodayDraftInput;
    plannedLines?: DispatchTodayPlannedLineInput[];
  },
) {
  await clearExpiredDispatchTodayFlags(prisma, input.companyId, input.piId);

  const pi = await prisma.proformaInvoice.findFirst({
    where: { id: input.piId, companyId: input.companyId },
    include: { ...piInclude, payments: true },
  });
  if (!pi) throw new Error("NOT_FOUND");

  await assertCustomerCreditClear(prisma, {
    companyId: input.companyId,
    customerId: pi.customerId,
  });

  const totalPaid = pi.payments.reduce(
    (sum, payment) => sum + decimalToNumber(payment.amount),
    0,
  );
  const outstanding = calculateOutstanding(decimalToNumber(pi.totalValue), totalPaid);
  if (
    !isReadyForDispatch(pi.status, outstanding, {
      hasApprovedCredit: hasApprovedPiCredit(pi.creditStatus),
    })
  ) {
    throw new Error("NOT_READY_FOR_DISPATCH");
  }

  const todayString = toDateOnly(new Date()).toISOString().slice(0, 10);
  const plannedLines = input.plannedLines ?? input.draft?.plannedLines;
  let plannedByItem: Map<string, number>;
  try {
    plannedByItem = resolveDispatchTodayPlannedQtyMap(pi.items, plannedLines);
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "INVALID_PLANNED_LINE") throw error;
      if (error.message === "INVALID_PLANNED_QTY") throw error;
    }
    throw error;
  }

  const heldByEarlyInvoice = await hasInvoicedBalance(prisma, pi.id);
  if (
    isDispatchTodayActive(
      pi.dispatchTodayDate,
      new Date(),
      pi.dispatchTodayMarkedAt,
      heldByEarlyInvoice,
    )
  ) {
    await assertEarlyInvoiceQtyUnchanged(prisma, pi.id, pi.items, plannedByItem);
    return prisma.$transaction(async (tx) => {
      await persistDispatchTodayPlannedQty(tx, pi.id, plannedByItem);
      const updated = await tx.proformaInvoice.update({
        where: { id: pi.id },
        data: draftFieldsFromInput(input.draft),
        include: piInclude,
      });
      return serializePi(updated, { pendingDispatchTodayApproval: false });
    });
  }

  assertDispatchTodayPlannedQtyTotal(plannedByItem, { requirePositiveTotal: true });

  const prepared = await prepareDispatchTodayCrossCompany(prisma, {
    companyId: input.companyId,
    piId: pi.id,
    fromCompanyId: input.fromCompanyId,
    plannedQtyByItemId: plannedByItem,
  });

  const daysUntil = daysUntilCommittedDispatch(pi.requiredDispatchMinDate, todayString);
  const needsEarlyApproval = needsEarlyDispatchTodayApproval(
    pi.requiredDispatchMinDate,
    todayString,
  );
  const needsCrossCompanyApproval = prepared.needsPlan;
  const needsApproval = needsEarlyApproval || needsCrossCompanyApproval;
  const committedDate = pi.requiredDispatchMinDate?.toISOString().slice(0, 10) ?? null;

  const fromCompany = needsCrossCompanyApproval
    ? await prisma.company.findUniqueOrThrow({
        where: { id: prepared.fromCompanyId! },
        select: { code: true },
      })
    : null;

  const approvalReasons = {
    daysUntil,
    needsEarly: needsEarlyApproval,
    fromCompanyCode: fromCompany?.code ?? null,
    committedDate,
  };

  const missingEarlyConfirm = needsEarlyApproval && !input.confirmEarly;
  const missingCrossCompanyConfirm =
    needsCrossCompanyApproval && !input.confirmCrossCompany;

  if (missingEarlyConfirm || missingCrossCompanyConfirm) {
    const confirmMessage = formatDispatchTodayConfirmationMessage(approvalReasons);
    throw new Error(
      `DISPATCH_TODAY_CONFIRMATION_REQUIRED|${JSON.stringify({
        needsEarly: needsEarlyApproval,
        daysUntil: daysUntil ?? 0,
        committedDate,
        needsCrossCompany: needsCrossCompanyApproval,
        fromCompanyCode: fromCompany?.code ?? null,
        message: confirmMessage,
      })}`,
    );
  }

  if (needsApproval) {
    const existing = await prisma.approvalRequest.findFirst({
      where: {
        moduleType: ApprovalModuleType.DISPATCH_TODAY,
        moduleId: pi.id,
        status: ApprovalRequestStatus.PENDING,
      },
    });
    if (existing) throw new Error("DISPATCH_TODAY_ALREADY_REQUESTED");

    const copy = buildDispatchTodayApprovalCopy(approvalReasons);

    return prisma.$transaction(async (tx) => {
      await persistDispatchTodayPlannedQty(tx, pi.id, plannedByItem);
      if (input.draft) {
        await tx.proformaInvoice.update({
          where: { id: pi.id },
          data: draftFieldsFromInput(input.draft),
        });
      }

      let planSerialized: SerializedPlan | null = null;
      if (needsCrossCompanyApproval) {
        // Keep plan PENDING under the single DISPATCH_TODAY approval —
        // do not create a separate CROSS_COMPANY_TRANSFER approval row.
        const plan = await createOrReplaceCrossCompanyPlan(tx, {
          piId: pi.id,
          toCompanyId: input.companyId,
          fromCompanyId: prepared.fromCompanyId!,
          shortfallLines: prepared.shortfallLines,
          requestedById: input.markedById,
          status: PiCrossCompanyTransferPlanStatus.PENDING,
        });
        planSerialized = {
          id: plan.id,
          status: plan.status,
          fromCompany: plan.fromCompany,
          toCompany: plan.toCompany,
          lines: plan.lines.map((line) => ({
            productId: line.productId,
            displayName: line.product.displayName,
            qty: decimalToNumber(line.qty),
            actualQty: decimalToNumber(line.actualQty),
            unitPurchaseCost: decimalToNumber(line.unitPurchaseCost),
            serials: [],
          })),
          approvedBy: null,
          approvedAt: null,
          inventoryTransferId: null,
          dispatchId: null,
        };
      }

      await tx.approvalRequest.create({
        data: {
          moduleType: ApprovalModuleType.DISPATCH_TODAY,
          moduleId: pi.id,
          requestedById: input.markedById,
          status: ApprovalRequestStatus.PENDING,
          remarks: copy.remarks,
        },
      });

      await writeAuditLogTx(tx, {
        tableName: "proforma_invoices",
        recordId: pi.id,
        action: "UPDATE",
        newValue: {
          dispatchTodayPendingApproval: true,
          daysUntil,
          crossCompanyFrom: fromCompany?.code ?? null,
          approvalRemarks: copy.remarks,
        },
        performedBy: input.markedById,
        companyId: input.companyId,
        reference: pi.piNo,
      });

      await notifyDispatchTodayApprovalNeeded(tx, {
        companyId: input.companyId,
        piNo: pi.piNo,
        daysUntil: daysUntil ?? 0,
        needsEarly: needsEarlyApproval,
        fromCompanyCode: fromCompany?.code ?? null,
        title: copy.title,
        message: formatDispatchTodayApprovalMessage(pi.piNo, approvalReasons),
      });

      const refreshed = await tx.proformaInvoice.findFirstOrThrow({
        where: { id: pi.id },
        include: piInclude,
      });
      return serializePi(refreshed, {
        pendingDispatchTodayApproval: true,
        crossCompanyTransfer: planSerialized,
      });
    });
  }

  // No early/cross-company gate — activate immediately for any role that can mark.
  return prisma.$transaction(async (tx) => {
    await persistDispatchTodayPlannedQty(tx, pi.id, plannedByItem);
    const updated = await activateDispatchToday(tx, {
      companyId: input.companyId,
      piId: pi.id,
      piNo: pi.piNo,
      markedById: input.markedById,
      draft: input.draft,
    });
    return serializePi(updated, {
      pendingDispatchTodayApproval: false,
      crossCompanyTransfer: null,
    });
  });
}

/**
 * After a DC carrying an early invoice is cancelled, the PI returns to Dispatch
 * Today without sales asking again.
 */
export async function reinstateDispatchTodayForEarlyInvoice(
  tx: Prisma.TransactionClient,
  input: {
    companyId: string;
    piId: string;
    performedById: string;
    vehicleNo: string;
    plannedByItem: Map<string, number>;
  },
) {
  const pi = await tx.proformaInvoice.findUniqueOrThrow({
    where: { id: input.piId },
    select: { piNo: true, items: { select: { id: true } } },
  });
  await persistDispatchTodayPlannedQty(
    tx,
    input.piId,
    new Map(pi.items.map((item) => [item.id, input.plannedByItem.get(item.id) ?? 0])),
  );
  await activateDispatchToday(tx, {
    companyId: input.companyId,
    piId: input.piId,
    piNo: pi.piNo,
    markedById: input.performedById,
    draft: { vehicleNo: input.vehicleNo },
  });
}

export async function approveDispatchToday(
  prisma: PrismaClient,
  input: {
    companyId: string;
    piId: string;
    approvedById: string;
    remarks?: string;
  },
) {
  await clearExpiredDispatchTodayFlags(prisma, input.companyId, input.piId);

  const pi = await prisma.proformaInvoice.findFirst({
    where: { id: input.piId, companyId: input.companyId },
    include: { ...piInclude, payments: true },
  });
  if (!pi) throw new Error("NOT_FOUND");

  const pending = await prisma.approvalRequest.findFirst({
    where: {
      moduleType: ApprovalModuleType.DISPATCH_TODAY,
      moduleId: pi.id,
      status: ApprovalRequestStatus.PENDING,
    },
  });
  if (!pending) throw new Error("NO_PENDING_DISPATCH_TODAY");

  const totalPaid = pi.payments.reduce(
    (sum, payment) => sum + decimalToNumber(payment.amount),
    0,
  );
  const outstanding = calculateOutstanding(decimalToNumber(pi.totalValue), totalPaid);
  if (
    !isReadyForDispatch(pi.status, outstanding, {
      hasApprovedCredit: hasApprovedPiCredit(pi.creditStatus),
    })
  ) {
    throw new Error("NOT_READY_FOR_DISPATCH");
  }

  return prisma.$transaction(async (tx) => {
    await tx.approvalRequest.update({
      where: { id: pending.id },
      data: {
        status: ApprovalRequestStatus.APPROVED,
        approvedById: input.approvedById,
        remarks: input.remarks,
      },
    });

    const pendingPlan = await tx.piCrossCompanyTransferPlan.findFirst({
      where: {
        piId: pi.id,
        status: PiCrossCompanyTransferPlanStatus.PENDING,
      },
      include: {
        fromCompany: { select: { id: true, code: true, name: true } },
        toCompany: { select: { id: true, code: true, name: true } },
        lines: {
          include: {
            product: { select: { id: true, displayName: true, serialTracking: true } },
            serials: { include: { serial: { select: { id: true, serialNumber: true } } } },
          },
        },
      },
    });

    let planSerialized: SerializedPlan | null = null;
    if (pendingPlan) {
      await tx.approvalRequest.updateMany({
        where: {
          moduleType: ApprovalModuleType.CROSS_COMPANY_TRANSFER,
          moduleId: pendingPlan.id,
          status: ApprovalRequestStatus.PENDING,
        },
        data: {
          status: ApprovalRequestStatus.APPROVED,
          approvedById: input.approvedById,
          remarks: input.remarks,
        },
      });

      const updatedPlan = await tx.piCrossCompanyTransferPlan.update({
        where: { id: pendingPlan.id },
        data: {
          status: PiCrossCompanyTransferPlanStatus.APPROVED,
          approvedById: input.approvedById,
          approvedAt: new Date(),
        },
        include: {
          fromCompany: { select: { id: true, code: true, name: true } },
          toCompany: { select: { id: true, code: true, name: true } },
          approvedBy: { select: { id: true, name: true } },
          lines: {
            include: {
              product: { select: { id: true, displayName: true, serialTracking: true } },
              serials: {
                include: { serial: { select: { id: true, serialNumber: true } } },
              },
            },
          },
        },
      });

      planSerialized = {
        id: updatedPlan.id,
        status: updatedPlan.status,
        fromCompany: updatedPlan.fromCompany,
        toCompany: updatedPlan.toCompany,
        lines: updatedPlan.lines.map((line) => ({
          productId: line.productId,
          displayName: line.product.displayName,
          qty: decimalToNumber(line.qty),
          actualQty: decimalToNumber(line.actualQty),
          unitPurchaseCost: decimalToNumber(line.unitPurchaseCost),
          serials: line.serials.map((row) => ({
            serialId: row.serialId,
            serialNumber: row.serial.serialNumber,
            unitPurchaseCost: decimalToNumber(row.unitPurchaseCost),
          })),
        })),
        approvedBy: updatedPlan.approvedBy,
        approvedAt: updatedPlan.approvedAt?.toISOString() ?? null,
        inventoryTransferId: updatedPlan.inventoryTransferId,
        dispatchId: updatedPlan.dispatchId,
      };
    }

    const updated = await activateDispatchToday(tx, {
      companyId: input.companyId,
      piId: pi.id,
      piNo: pi.piNo,
      markedById: input.approvedById,
    });
    return serializePi(updated, {
      pendingDispatchTodayApproval: false,
      crossCompanyTransfer: planSerialized,
    });
  });
}

export async function rejectDispatchToday(
  prisma: PrismaClient,
  input: {
    companyId: string;
    piId: string;
    rejectedById: string;
    reason: string;
  },
) {
  await clearExpiredDispatchTodayFlags(prisma, input.companyId, input.piId);

  const pi = await prisma.proformaInvoice.findFirst({
    where: { id: input.piId, companyId: input.companyId },
  });
  if (!pi) throw new Error("NOT_FOUND");

  const pending = await prisma.approvalRequest.findFirst({
    where: {
      moduleType: ApprovalModuleType.DISPATCH_TODAY,
      moduleId: pi.id,
      status: ApprovalRequestStatus.PENDING,
    },
  });
  if (!pending) throw new Error("NO_PENDING_DISPATCH_TODAY");

  return prisma.$transaction(async (tx) => {
    await tx.approvalRequest.update({
      where: { id: pending.id },
      data: {
        status: ApprovalRequestStatus.REJECTED,
        approvedById: input.rejectedById,
        remarks: input.reason,
      },
    });

    const pendingPlans = await tx.piCrossCompanyTransferPlan.findMany({
      where: {
        piId: pi.id,
        status: PiCrossCompanyTransferPlanStatus.PENDING,
      },
      select: { id: true },
    });

    if (pendingPlans.length) {
      await tx.piCrossCompanyTransferPlan.updateMany({
        where: { id: { in: pendingPlans.map((row) => row.id) } },
        data: {
          status: PiCrossCompanyTransferPlanStatus.REJECTED,
          rejectionReason: input.reason,
        },
      });
      await tx.approvalRequest.updateMany({
        where: {
          moduleType: ApprovalModuleType.CROSS_COMPANY_TRANSFER,
          moduleId: { in: pendingPlans.map((row) => row.id) },
          status: ApprovalRequestStatus.PENDING,
        },
        data: {
          status: ApprovalRequestStatus.REJECTED,
          approvedById: input.rejectedById,
          remarks: input.reason,
        },
      });
    }

    await clearDispatchTodayPlannedQtyForPi(tx, pi.id);

    const updated = await tx.proformaInvoice.findUniqueOrThrow({
      where: { id: pi.id },
      include: piInclude,
    });

    await writeAuditLogTx(tx, {
      tableName: "proforma_invoices",
      recordId: pi.id,
      action: "UPDATE",
      newValue: {
        decision: "REJECTED",
        module: "DISPATCH_TODAY",
        reason: input.reason,
      },
      performedBy: input.rejectedById,
      companyId: input.companyId,
      reference: pi.piNo,
    });

    return serializePi(updated, { pendingDispatchTodayApproval: false });
  });
}

/**
 * Sales withdraws a pending dispatch-today approval or clears an active
 * dispatch-today mark (before warehouse has started / completed a DC).
 */
export async function recallDispatchToday(
  prisma: PrismaClient,
  input: {
    companyId: string;
    piId: string;
    recalledById: string;
    reason?: string;
  },
) {
  await clearExpiredDispatchTodayFlags(prisma, input.companyId, input.piId);

  const pi = await prisma.proformaInvoice.findFirst({
    where: { id: input.piId, companyId: input.companyId },
  });
  if (!pi) throw new Error("NOT_FOUND");

  const active = isDispatchTodayActive(
    pi.dispatchTodayDate,
    new Date(),
    pi.dispatchTodayMarkedAt,
  );

  const pending = await prisma.approvalRequest.findFirst({
    where: {
      moduleType: ApprovalModuleType.DISPATCH_TODAY,
      moduleId: pi.id,
      status: ApprovalRequestStatus.PENDING,
    },
  });

  await assertNoInvoicedEarlyInvoice(prisma, pi.id);
  if (!active && !pending) {
    throw new Error("NOTHING_TO_RECALL");
  }

  const blockingDispatch = await prisma.dispatch.findFirst({
    where: {
      proformaInvoiceId: pi.id,
      status: {
        in: [DispatchStatus.DRAFT, DispatchStatus.CANCEL_PENDING],
      },
    },
    select: { id: true, status: true },
  });
  if (blockingDispatch) throw new Error("HAS_ACTIVE_DISPATCH");

  const completedPlan = await prisma.piCrossCompanyTransferPlan.findFirst({
    where: {
      piId: pi.id,
      status: PiCrossCompanyTransferPlanStatus.COMPLETED,
    },
    select: { id: true },
  });
  if (completedPlan) throw new Error("TRANSFER_ALREADY_COMPLETED");

  const reason = input.reason?.trim() || "Dispatch today recalled by sales";

  return prisma.$transaction(async (tx) => {
    await withdrawPendingEarlyInvoices(tx, {
      piIds: [pi.id],
      performedById: input.recalledById,
      reason,
    });
    if (pending) {
      await tx.approvalRequest.update({
        where: { id: pending.id },
        data: {
          status: ApprovalRequestStatus.REJECTED,
          approvedById: input.recalledById,
          remarks: reason,
        },
      });
    }

    await cancelOpenCrossCompanyPlansForPi(tx, {
      piId: pi.id,
      performedById: input.recalledById,
      reason,
    });

    if (active) {
      await restoreBookingReservationDates(tx, {
        companyId: input.companyId,
        piId: pi.id,
        minDate: pi.requiredDispatchMinDate,
        maxDate: pi.requiredDispatchMaxDate,
        updatedById: input.recalledById,
      });
    }

    const updated = await tx.proformaInvoice.update({
      where: { id: pi.id },
      data: {
        dispatchTodayDate: null,
        dispatchTodayMarkedAt: null,
        dispatchTodayMarkedById: null,
        dispatchDraftVehicleNo: null,
        dispatchDraftDriverName: null,
        dispatchDraftReceiverName: null,
        dispatchDraftReceiverMobile: null,
        dispatchDraftNotes: null,
      },
      include: piInclude,
    });

    await clearDispatchTodayPlannedQtyForPi(tx, pi.id);

    await writeAuditLogTx(tx, {
      tableName: "proforma_invoices",
      recordId: pi.id,
      action: "UPDATE",
      newValue: {
        decision: "RECALLED",
        module: "DISPATCH_TODAY",
        reason,
        wasActive: active,
        hadPendingApproval: Boolean(pending),
      },
      performedBy: input.recalledById,
      companyId: input.companyId,
      reference: pi.piNo,
    });

    if (active) {
      await notifyWarehouseDispatchTodayRecalled(tx, {
        companyId: input.companyId,
        piNo: pi.piNo,
      });
    }

    return serializePi(updated, { pendingDispatchTodayApproval: false });
  });
}

const PI_CANCELABLE_STATUSES: ProformaInvoiceStatus[] = [
  ProformaInvoiceStatus.DRAFT,
  ProformaInvoiceStatus.ISSUED,
  ProformaInvoiceStatus.PENDING_BOOKING,
  ProformaInvoiceStatus.BOOKED,
];

async function releasePiBookingReservations(
  tx: Prisma.TransactionClient,
  input: {
    companyId: string;
    piId: string;
    piNo: string;
    performedById: string;
    notes?: string;
  },
) {
  const reservations = await tx.inventoryEvent.findMany({
    where: {
      companyId: input.companyId,
      sourceType: "PROFORMA_INVOICE",
      sourceId: input.piId,
      eventType: InventoryEventType.BOOKING_RESERVATION,
      status: { not: InventoryEventStatus.CANCELLED },
    },
  });

  for (const reservation of reservations) {
    const existingRelease = await tx.inventoryEvent.findFirst({
      where: {
        replacesEventId: reservation.id,
        eventType: InventoryEventType.BOOKING_RELEASE,
        status: { not: InventoryEventStatus.CANCELLED },
      },
    });
    if (existingRelease) continue;

    await createEvent(tx, {
      companyId: reservation.companyId,
      warehouseId: reservation.warehouseId,
      productId: reservation.productId,
      eventType: InventoryEventType.BOOKING_RELEASE,
      quantity: decimalToNumber(reservation.quantity),
      effectiveDate: new Date(),
      sourceType: reservation.sourceType,
      sourceId: reservation.sourceId,
      sourceNumber: reservation.sourceNumber,
      replacesEventId: reservation.id,
      notes: input.notes ?? `Released booking for cancelled ${input.piNo}`,
      createdById: input.performedById,
    });
  }
}

export async function unbookProformaInvoice(
  prisma: PrismaClient,
  input: {
    companyId: string;
    piId: string;
    performedById: string;
  },
) {
  const pi = await prisma.proformaInvoice.findFirst({
    where: { id: input.piId, companyId: input.companyId },
  });
  if (!pi) throw new Error("NOT_FOUND");
  if (!canUnbookProformaInvoice({ status: pi.status })) {
    throw new Error("INVALID_STATUS");
  }

  const activeDispatch = await prisma.dispatch.findFirst({
    where: {
      proformaInvoiceId: pi.id,
      status: { not: DispatchStatus.CANCELLED },
    },
    select: { id: true },
  });
  if (activeDispatch) throw new Error("HAS_ACTIVE_DISPATCH");

  await assertNoInvoicedEarlyInvoice(prisma, input.piId);

  return prisma.$transaction(async (tx) => {
    await withdrawPendingEarlyInvoices(tx, {
      piIds: [input.piId],
      performedById: input.performedById,
      reason: "PI was unbooked",
    });
    await releasePiBookingReservations(tx, {
      companyId: input.companyId,
      piId: pi.id,
      piNo: pi.piNo,
      performedById: input.performedById,
      notes: `Released booking for unbooked ${pi.piNo}`,
    });

    await tx.proformaInvoiceSerial.deleteMany({
      where: { piId: pi.id },
    });

    await tx.approvalRequest.updateMany({
      where: {
        moduleType: {
          in: [ApprovalModuleType.BOOKING, ApprovalModuleType.DISPATCH_TODAY],
        },
        moduleId: pi.id,
        status: ApprovalRequestStatus.PENDING,
      },
      data: {
        status: ApprovalRequestStatus.REJECTED,
        approvedById: input.performedById,
        remarks: "Rejected because PI was unbooked for edit",
      },
    });

    const updated = await tx.proformaInvoice.update({
      where: { id: pi.id },
      data: {
        status: ProformaInvoiceStatus.ISSUED,
        warehouseId: null,
        bookedAt: null,
        bookedById: null,
        requiredDispatchMinDate: null,
        requiredDispatchMaxDate: null,
        dispatchTodayDate: null,
        dispatchTodayMarkedAt: null,
        dispatchTodayMarkedById: null,
        ...dispatchQueueClearData(),
        dispatchDraftVehicleNo: null,
        dispatchDraftDriverName: null,
        dispatchDraftReceiverName: null,
        dispatchDraftReceiverMobile: null,
        dispatchDraftNotes: null,
      },
      include: piInclude,
    });

    await writeAuditLogTx(tx, {
      tableName: "proforma_invoices",
      recordId: pi.id,
      action: "UPDATE",
      oldValue: { status: pi.status },
      newValue: { status: ProformaInvoiceStatus.ISSUED, unbooked: true },
      performedBy: input.performedById,
      companyId: input.companyId,
      reference: pi.piNo,
    });

    return serializePi(updated);
  });
}

export async function closePartialDispatchPi(
  prisma: PrismaClient,
  input: {
    companyId: string;
    piId: string;
    performedById: string;
    remarks?: string;
  },
) {
  const pi = await prisma.proformaInvoice.findFirst({
    where: { id: input.piId, companyId: input.companyId },
    include: { items: true },
  });
  if (!pi) throw new Error("NOT_FOUND");
  if (pi.status === ProformaInvoiceStatus.CLOSED_PARTIAL) {
    throw new Error("ALREADY_CLOSED");
  }
  if (!canClosePartialDispatchPi({ status: pi.status })) {
    throw new Error("INVALID_STATUS");
  }

  const remainingLines = pi.items
    .map((item) => ({
      productId: item.productId,
      remainingQty: getPiRemainingQty(
        decimalToNumber(item.qty),
        decimalToNumber(item.dispatchedQty),
      ),
    }))
    .filter((line) => line.remainingQty > 0);
  if (remainingLines.length === 0) throw new Error("NOTHING_TO_CLOSE");

  const openDispatch = await prisma.dispatch.findFirst({
    where: {
      proformaInvoiceId: pi.id,
      status: { in: [DispatchStatus.DRAFT, DispatchStatus.CANCEL_PENDING] },
    },
    select: { id: true },
  });
  if (openDispatch) throw new Error("HAS_OPEN_DISPATCH");

  const remarks = input.remarks?.trim() || null;
  const closedAt = new Date();
  const dispatchTodayWasActive = Boolean(pi.dispatchTodayDate);

  await assertNoInvoicedEarlyInvoice(prisma, input.piId);

  return prisma.$transaction(async (tx) => {
    await withdrawPendingEarlyInvoices(tx, {
      piIds: [input.piId],
      performedById: input.performedById,
      reason: "PI was closed with partial dispatch",
    });
    await releasePiBookingReservations(tx, {
      companyId: input.companyId,
      piId: pi.id,
      piNo: pi.piNo,
      performedById: input.performedById,
      notes: `Released remaining booking for closed partial ${pi.piNo}`,
    });

    const piSerials = await tx.proformaInvoiceSerial.findMany({
      where: { piId: pi.id },
      select: { serialId: true },
    });
    if (piSerials.length > 0) {
      await tx.inventorySerial.updateMany({
        where: {
          id: { in: piSerials.map((row) => row.serialId) },
          status: SerialStatus.BOOKED,
        },
        data: { status: SerialStatus.AVAILABLE },
      });
      await tx.proformaInvoiceSerial.deleteMany({
        where: { piId: pi.id },
      });
    }

    await cancelOpenCrossCompanyPlansForPi(tx, {
      piId: pi.id,
      performedById: input.performedById,
      reason: remarks ?? "PI closed with partial dispatch",
    });

    await tx.approvalRequest.updateMany({
      where: {
        moduleType: {
          in: [ApprovalModuleType.BOOKING, ApprovalModuleType.DISPATCH_TODAY],
        },
        moduleId: pi.id,
        status: ApprovalRequestStatus.PENDING,
      },
      data: {
        status: ApprovalRequestStatus.REJECTED,
        approvedById: input.performedById,
        remarks: remarks ?? "Rejected because PI was closed with partial dispatch",
      },
    });

    const updated = await tx.proformaInvoice.update({
      where: { id: pi.id },
      data: {
        status: ProformaInvoiceStatus.CLOSED_PARTIAL,
        closedAt,
        closedById: input.performedById,
        closedRemarks: remarks,
        dispatchTodayDate: null,
        dispatchTodayMarkedAt: null,
        dispatchTodayMarkedById: null,
        ...dispatchQueueClearData(),
        dispatchDraftVehicleNo: null,
        dispatchDraftDriverName: null,
        dispatchDraftReceiverName: null,
        dispatchDraftReceiverMobile: null,
        dispatchDraftNotes: null,
      },
      include: piInclude,
    });

    await writeAuditLogTx(tx, {
      tableName: "proforma_invoices",
      recordId: pi.id,
      action: "UPDATE",
      oldValue: { status: pi.status },
      newValue: {
        status: ProformaInvoiceStatus.CLOSED_PARTIAL,
        closedPartial: true,
        remainingLines,
        remarks,
      },
      performedBy: input.performedById,
      companyId: input.companyId,
      reference: pi.piNo,
    });

    if (dispatchTodayWasActive) {
      await notifyWarehouseDispatchTodayRecalled(tx, {
        companyId: input.companyId,
        piNo: pi.piNo,
      });
    }

    return serializePi(updated, { pendingDispatchTodayApproval: false });
  });
}

/**
 * Super admin only: reopens a PI closed with partial dispatch back to
 * PARTIALLY_DISPATCHED so the remaining quantity can be dispatched again.
 * Booking reservations released at close are NOT restored automatically.
 */
export async function reopenPartialDispatchPi(
  prisma: PrismaClient,
  input: {
    companyId: string;
    piId: string;
    performedById: string;
    remarks?: string;
  },
) {
  const pi = await prisma.proformaInvoice.findFirst({
    where: { id: input.piId, companyId: input.companyId },
    select: { id: true, piNo: true, status: true },
  });
  if (!pi) throw new Error("NOT_FOUND");
  if (pi.status !== ProformaInvoiceStatus.CLOSED_PARTIAL) {
    throw new Error("INVALID_STATUS");
  }

  const remarks = input.remarks?.trim() || null;

  return prisma.$transaction(async (tx) => {
    const updated = await tx.proformaInvoice.update({
      where: { id: pi.id },
      data: {
        status: ProformaInvoiceStatus.PARTIALLY_DISPATCHED,
        closedAt: null,
        closedById: null,
        closedRemarks: null,
      },
      include: piInclude,
    });

    await writeAuditLogTx(tx, {
      tableName: "proforma_invoices",
      recordId: pi.id,
      action: "UPDATE",
      oldValue: { status: ProformaInvoiceStatus.CLOSED_PARTIAL },
      newValue: {
        status: ProformaInvoiceStatus.PARTIALLY_DISPATCHED,
        reopenedPartial: true,
        remarks,
      },
      performedBy: input.performedById,
      companyId: input.companyId,
      reference: pi.piNo,
    });

    return serializePi(updated, { pendingDispatchTodayApproval: false });
  });
}

export async function requestPiCancel(
  prisma: PrismaClient,
  input: {
    companyId: string;
    piId: string;
    requestedById: string;
    remarks?: string;
  },
) {
  const pi = await prisma.proformaInvoice.findFirst({
    where: { id: input.piId, companyId: input.companyId },
  });
  if (!pi) throw new Error("NOT_FOUND");
  if (!PI_CANCELABLE_STATUSES.includes(pi.status)) {
    throw new Error("INVALID_STATUS");
  }

  const activeDispatch = await prisma.dispatch.findFirst({
    where: {
      proformaInvoiceId: pi.id,
      status: { not: DispatchStatus.CANCELLED },
    },
    select: { id: true },
  });
  if (activeDispatch) throw new Error("HAS_ACTIVE_DISPATCH");

  const existing = await prisma.approvalRequest.findFirst({
    where: {
      moduleType: ApprovalModuleType.PI_CANCEL,
      moduleId: pi.id,
      status: ApprovalRequestStatus.PENDING,
    },
  });
  if (existing) throw new Error("CANCEL_ALREADY_REQUESTED");

  await assertNoInvoicedEarlyInvoice(prisma, input.piId);

  return prisma.$transaction(async (tx) => {
    await withdrawPendingEarlyInvoices(tx, {
      piIds: [input.piId],
      performedById: input.requestedById,
      reason: "PI cancel was requested",
    });
    const updated = await tx.proformaInvoice.update({
      where: { id: pi.id },
      data: { status: ProformaInvoiceStatus.CANCEL_PENDING },
      include: piInclude,
    });

    await tx.approvalRequest.create({
      data: {
        moduleType: ApprovalModuleType.PI_CANCEL,
        moduleId: pi.id,
        requestedById: input.requestedById,
        status: ApprovalRequestStatus.PENDING,
        remarks: input.remarks,
      },
    });

    await tx.approvalRequest.updateMany({
      where: {
        moduleType: {
          in: [ApprovalModuleType.BOOKING, ApprovalModuleType.DISPATCH_TODAY],
        },
        moduleId: pi.id,
        status: ApprovalRequestStatus.PENDING,
      },
      data: {
        status: ApprovalRequestStatus.REJECTED,
        approvedById: input.requestedById,
        remarks: input.remarks ?? "Rejected because PI cancel was requested",
      },
    });

    await writeAuditLogTx(tx, {
      tableName: "proforma_invoices",
      recordId: pi.id,
      action: "UPDATE",
      oldValue: { status: pi.status },
      newValue: { status: ProformaInvoiceStatus.CANCEL_PENDING },
      performedBy: input.requestedById,
      companyId: input.companyId,
      reference: pi.piNo,
    });

    await notifyPiCancelApprovalNeeded(tx, {
      companyId: input.companyId,
      piNo: pi.piNo,
    });

    return serializePi(updated);
  });
}

export async function approvePiCancel(
  prisma: PrismaClient,
  input: {
    companyId: string;
    piId: string;
    approvedById: string;
    remarks?: string;
  },
) {
  const pi = await prisma.proformaInvoice.findFirst({
    where: { id: input.piId, companyId: input.companyId },
  });
  if (!pi) throw new Error("NOT_FOUND");
  if (pi.status !== ProformaInvoiceStatus.CANCEL_PENDING) {
    throw new Error("INVALID_STATUS");
  }

  const activeDispatch = await prisma.dispatch.findFirst({
    where: {
      proformaInvoiceId: pi.id,
      status: { not: DispatchStatus.CANCELLED },
    },
    select: { id: true },
  });
  if (activeDispatch) throw new Error("HAS_ACTIVE_DISPATCH");

  await assertNoInvoicedEarlyInvoice(prisma, input.piId);

  return prisma.$transaction(async (tx) => {
    await withdrawPendingEarlyInvoices(tx, {
      piIds: [input.piId],
      performedById: input.approvedById,
      reason: "PI was cancelled",
    });
    await releasePiBookingReservations(tx, {
      companyId: input.companyId,
      piId: pi.id,
      piNo: pi.piNo,
      performedById: input.approvedById,
    });

    await releaseBankAllocationsForCancelledPi(tx, {
      companyId: input.companyId,
      piId: pi.id,
      piNo: pi.piNo,
      performedById: input.approvedById,
    });

    await tx.proformaInvoiceSerial.deleteMany({
      where: { piId: pi.id },
    });

    const updated = await tx.proformaInvoice.update({
      where: { id: pi.id },
      data: {
        status: ProformaInvoiceStatus.CANCELLED,
        dispatchTodayDate: null,
        dispatchTodayMarkedAt: null,
        dispatchTodayMarkedById: null,
        ...dispatchQueueClearData(),
        dispatchDraftVehicleNo: null,
        dispatchDraftDriverName: null,
        dispatchDraftReceiverName: null,
        dispatchDraftReceiverMobile: null,
        dispatchDraftNotes: null,
      },
      include: piInclude,
    });

    await tx.approvalRequest.updateMany({
      where: {
        moduleType: ApprovalModuleType.PI_CANCEL,
        moduleId: pi.id,
        status: ApprovalRequestStatus.PENDING,
      },
      data: {
        status: ApprovalRequestStatus.APPROVED,
        approvedById: input.approvedById,
        remarks: input.remarks,
      },
    });

    await tx.approvalRequest.updateMany({
      where: {
        moduleType: {
          in: [ApprovalModuleType.BOOKING, ApprovalModuleType.DISPATCH_TODAY],
        },
        moduleId: pi.id,
        status: ApprovalRequestStatus.PENDING,
      },
      data: {
        status: ApprovalRequestStatus.REJECTED,
        approvedById: input.approvedById,
        remarks: input.remarks ?? "Rejected because PI was cancelled",
      },
    });

    await writeAuditLogTx(tx, {
      tableName: "proforma_invoices",
      recordId: pi.id,
      action: "CANCEL",
      newValue: { status: ProformaInvoiceStatus.CANCELLED },
      performedBy: input.approvedById,
      companyId: input.companyId,
      reference: pi.piNo,
    });

    await notifyPiCancelled(tx, {
      salesUserId: pi.salesUserId,
      piNo: pi.piNo,
    });

    return serializePi(updated);
  });
}

export async function rejectPiCancel(
  prisma: PrismaClient,
  input: {
    companyId: string;
    piId: string;
    rejectedById: string;
    reason: string;
  },
) {
  const pi = await prisma.proformaInvoice.findFirst({
    where: { id: input.piId, companyId: input.companyId },
  });
  if (!pi) throw new Error("NOT_FOUND");
  if (pi.status !== ProformaInvoiceStatus.CANCEL_PENDING) {
    throw new Error("INVALID_STATUS");
  }

  const pending = await prisma.approvalRequest.findFirst({
    where: {
      moduleType: ApprovalModuleType.PI_CANCEL,
      moduleId: pi.id,
      status: ApprovalRequestStatus.PENDING,
    },
  });
  if (!pending) throw new Error("NO_PENDING_APPROVAL");

  const logs = await prisma.auditLog.findMany({
    where: {
      tableName: "proforma_invoices",
      recordId: pi.id,
      companyId: input.companyId,
    },
    orderBy: { performedAt: "desc" },
    take: 20,
  });

  let previousStatus: ProformaInvoiceStatus | null = null;
  for (const log of logs) {
    const newValue = log.newValue as { status?: string } | null;
    const oldValue = log.oldValue as { status?: string } | null;
    if (newValue?.status === ProformaInvoiceStatus.CANCEL_PENDING && oldValue?.status) {
      previousStatus = oldValue.status as ProformaInvoiceStatus;
      break;
    }
  }

  if (!previousStatus || !PI_CANCELABLE_STATUSES.includes(previousStatus)) {
    const reservation = await prisma.inventoryEvent.findFirst({
      where: {
        companyId: input.companyId,
        sourceType: "PROFORMA_INVOICE",
        sourceId: pi.id,
        eventType: InventoryEventType.BOOKING_RESERVATION,
        status: { not: InventoryEventStatus.CANCELLED },
      },
      select: { id: true },
    });
    previousStatus = reservation
      ? ProformaInvoiceStatus.BOOKED
      : ProformaInvoiceStatus.ISSUED;
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.proformaInvoice.update({
      where: { id: pi.id },
      data: { status: previousStatus },
      include: piInclude,
    });

    await tx.approvalRequest.update({
      where: { id: pending.id },
      data: {
        status: ApprovalRequestStatus.REJECTED,
        approvedById: input.rejectedById,
        remarks: input.reason,
      },
    });

    if (previousStatus === ProformaInvoiceStatus.PENDING_BOOKING) {
      const existingBooking = await tx.approvalRequest.findFirst({
        where: {
          moduleType: ApprovalModuleType.BOOKING,
          moduleId: pi.id,
          status: ApprovalRequestStatus.PENDING,
        },
      });
      if (!existingBooking) {
        await tx.approvalRequest.create({
          data: {
            moduleType: ApprovalModuleType.BOOKING,
            moduleId: pi.id,
            requestedById: input.rejectedById,
            status: ApprovalRequestStatus.PENDING,
            remarks: "Reopened after PI cancel rejection",
          },
        });
      }
    }

    await writeAuditLogTx(tx, {
      tableName: "proforma_invoices",
      recordId: pi.id,
      action: "UPDATE",
      oldValue: { status: ProformaInvoiceStatus.CANCEL_PENDING },
      newValue: {
        status: previousStatus,
        decision: "REJECTED",
        reason: input.reason,
      },
      performedBy: input.rejectedById,
      companyId: input.companyId,
      reference: pi.piNo,
    });

    return serializePi(updated);
  });
}


/** Maps partial-dispatch edit errors to API responses (null = not an edit error). */
export function describePiEditError(
  message: string,
): { code: string; message: string; status: number; details?: unknown } | null {
  if (message.startsWith("QTY_BELOW_DISPATCHED|")) {
    const dispatched = message.split("|")[2];
    return {
      code: "QTY_BELOW_DISPATCHED",
      message: `Quantity cannot be reduced below the ${dispatched} units already dispatched on a line.`,
      status: 400,
    };
  }
  if (message.startsWith("DISPATCHED_LINE_REMOVED|")) {
    return {
      code: "DISPATCHED_LINE_REMOVED",
      message:
        "A line that has dispatched units cannot be removed or changed to another product. Add a new line instead.",
      status: 400,
    };
  }
  if (message === "LINE_HAS_DISPATCH_HISTORY") {
    return {
      code: "LINE_HAS_DISPATCH_HISTORY",
      message: "A line with dispatch history cannot be removed.",
      status: 400,
    };
  }
  if (message === "WAREHOUSE_REQUIRED") {
    return {
      code: "WAREHOUSE_REQUIRED",
      message: "This PI has no booking warehouse, so added quantity cannot be booked.",
      status: 400,
    };
  }
  if (message.startsWith("INSUFFICIENT_PROJECTED_STOCK|")) {
    const shortage = parseInsufficientProjectedStockError(message);
    return {
      code: "INSUFFICIENT_PROJECTED_STOCK",
      message: shortage
        ? `Added quantity needs a fresh booking. ${formatInsufficientProjectedStockMessage(shortage)}`
        : "No stock available to book the added quantity.",
      status: 400,
      details: shortage ?? undefined,
    };
  }
  return null;
}
