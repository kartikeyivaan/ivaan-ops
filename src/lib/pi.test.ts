import { describe, expect, it } from "vitest";
import {
  BOOKING_ADVANCE_PERCENT,
  buildDispatchTodayApprovalCopy,
  calculateAdvanceRequired,
  calculateOutstanding,
  canCloseFromPendingDispatch,
  canClosePartialDispatchPi,
  canEditProformaInvoice,
  canRecordQueuedDispatchOnPi,
  canRequestCancelFromPendingDispatch,
  daysOnPendingDispatch,
  historicDispatchDateWindow,
  isHistoricDispatchDateAllowed,
  isPendingDispatchListStatus,
  canUnbookProformaInvoice,
  canRecordPaymentAgainstPi,
  canManageExistingPiPayment,
  canRequestBooking,
  formatProformaStatus,
  getPiRemainingQty,
  daysUntilCommittedDispatch,
  formatDispatchTodayApprovalMessage,
  formatDispatchTodayConfirmationMessage,
  getDispatchTodayCutoff,
  isDispatchTodayActive,
  isOutstandingWithinTolerance,
  isReadyForDispatch,
  maxPaymentAmountOnEdit,
  needsEarlyDispatchTodayApproval,
  PAYMENT_OUTSTANDING_TOLERANCE_INR,
  resolveBookingRequirement,
  planPiEditLines,
  piEditAddedQtyByProduct,
} from "@/lib/proforma-invoices";
import {
  canApproveBooking,
  canApproveDispatchToday,
  canClosePartialPi,
  canManageProformaInvoices,
  canRecordQueuedDispatch,
  canViewPendingDispatches,
  canMarkDispatchToday,
  canRecallDispatchToday,
  canRecordPayments,
  canViewProformaInvoices,
} from "@/lib/pi-permissions";
import {
  bookingNetAvailableAfterRequest,
  bookingShortageQty,
  calendarDaysBetween,
  encodeInsufficientProjectedStockError,
  formatInsufficientProjectedStockMessage,
  isBookingStockInsufficient,
  isSalesBookingExcludedWarehouse,
  mergeProjectedAvailableByDate,
  parseInsufficientProjectedStockError,
  resolveBookingStockDecision,
  resolveCoverageProjectionEndDate,
} from "@/lib/pi-service";
import { ROLES } from "@/lib/rbac";
import type { InventoryProjectionDay } from "@/lib/inventory-projection";

describe("proforma invoice calculations", () => {
  it("calculates advance required from the committed percentage", () => {
    expect(calculateAdvanceRequired(100000)).toBe(50000);
    expect(calculateAdvanceRequired(100000, 30)).toBe(30000);
    expect(BOOKING_ADVANCE_PERCENT).toBe(50);
  });

  it("calculates outstanding as PI value minus payments", () => {
    expect(calculateOutstanding(100000, 40000)).toBe(60000);
    expect(calculateOutstanding(100000, 120000)).toBe(0);
  });

  it("allows booking only when advance is met", () => {
    expect(canRequestBooking(100000, 50000)).toBe(true);
    expect(canRequestBooking(100000, 49999)).toBe(false);
    expect(
      canRequestBooking(100000, 30000, {
        allowed: true,
        requiredPaymentPercent: 30,
      }),
    ).toBe(true);
    expect(
      canRequestBooking(100000, 29999, {
        allowed: true,
        requiredPaymentPercent: 30,
      }),
    ).toBe(false);
  });

  it("allows booking when outstanding is under the ₹10 tolerance", () => {
    expect(PAYMENT_OUTSTANDING_TOLERANCE_INR).toBe(10);
    expect(isOutstandingWithinTolerance(9.99)).toBe(true);
    expect(isOutstandingWithinTolerance(10)).toBe(false);
    expect(canRequestBooking(100000, 99991)).toBe(true);
    expect(
      canRequestBooking(100000, 99991, {
        allowed: true,
        requiredPaymentPercent: 100,
      }),
    ).toBe(true);
    expect(
      canRequestBooking(100000, 99990, {
        allowed: true,
        requiredPaymentPercent: 100,
      }),
    ).toBe(false);
  });

  it("allows remaining payments after booking while outstanding", () => {
    expect(canRecordPaymentAgainstPi("BOOKED", 50000)).toBe(true);
    expect(canRecordPaymentAgainstPi("PARTIALLY_DISPATCHED", 1000)).toBe(true);
    expect(canRecordPaymentAgainstPi("BOOKED", 0)).toBe(false);
    expect(canRecordPaymentAgainstPi("FULLY_DISPATCHED", 100)).toBe(true);
    expect(canRecordPaymentAgainstPi("CLOSED_PARTIAL", 100)).toBe(true);
  });

  it("allows editing existing payments except on draft or cancelled PIs", () => {
    expect(canManageExistingPiPayment("ISSUED")).toBe(true);
    expect(canManageExistingPiPayment("BOOKED")).toBe(true);
    expect(canManageExistingPiPayment("FULLY_DISPATCHED")).toBe(true);
    expect(canManageExistingPiPayment("DRAFT")).toBe(false);
    expect(canManageExistingPiPayment("CANCELLED")).toBe(false);
    expect(canManageExistingPiPayment("CANCEL_PENDING")).toBe(false);
  });

  it("allows editing drafts and issued PIs even with payments or credit", () => {
    expect(canEditProformaInvoice({ status: "DRAFT" })).toBe(true);
    expect(canEditProformaInvoice({ status: "ISSUED", paymentCount: 0, creditStatus: "NONE" })).toBe(
      true,
    );
    expect(canEditProformaInvoice({ status: "ISSUED", paymentCount: 1 })).toBe(true);
    expect(canEditProformaInvoice({ status: "ISSUED", totalPaid: 5000 })).toBe(true);
    expect(
      canEditProformaInvoice({ status: "ISSUED", paymentCount: 0, creditStatus: "PENDING_SM" }),
    ).toBe(true);
    expect(
      canEditProformaInvoice({ status: "ISSUED", paymentCount: 0, creditStatus: "APPROVED" }),
    ).toBe(true);
    expect(canEditProformaInvoice({ status: "BOOKED" })).toBe(false);
    expect(canEditProformaInvoice({ status: "PENDING_BOOKING" })).toBe(false);
    expect(canEditProformaInvoice({ status: "PARTIALLY_DISPATCHED" })).toBe(true);
    expect(
      canEditProformaInvoice({ status: "PARTIALLY_DISPATCHED", hasPendingEdit: true }),
    ).toBe(false);
    expect(canEditProformaInvoice({ status: "FULLY_DISPATCHED" })).toBe(false);
    expect(canEditProformaInvoice({ status: "CANCELLED" })).toBe(false);
    expect(canEditProformaInvoice({ status: "DRAFT", hasPendingEdit: true })).toBe(false);
  });

  it("allows unbooking pending-booking and booked PIs before edit", () => {
    expect(canUnbookProformaInvoice({ status: "BOOKED" })).toBe(true);
    expect(canUnbookProformaInvoice({ status: "PENDING_BOOKING" })).toBe(true);
    expect(canUnbookProformaInvoice({ status: "ISSUED" })).toBe(false);
    expect(canUnbookProformaInvoice({ status: "PARTIALLY_DISPATCHED" })).toBe(false);
  });

  it("allows closing only partially dispatched PIs and releases remaining qty", () => {
    expect(canClosePartialDispatchPi({ status: "PARTIALLY_DISPATCHED" })).toBe(true);
    expect(canClosePartialDispatchPi({ status: "BOOKED" })).toBe(false);
    expect(canClosePartialDispatchPi({ status: "FULLY_DISPATCHED" })).toBe(false);
    expect(canClosePartialDispatchPi({ status: "CLOSED_PARTIAL" })).toBe(false);
    expect(getPiRemainingQty(40, 36)).toBe(4);
    expect(getPiRemainingQty(10, 10)).toBe(0);
    expect(formatProformaStatus("CLOSED_PARTIAL")).toBe("Closed (Partial Dispatch)");
  });

  it("keeps marked PIs on the pending dispatch list until a terminal action", () => {
    expect(isPendingDispatchListStatus("BOOKED")).toBe(true);
    expect(isPendingDispatchListStatus("PARTIALLY_DISPATCHED")).toBe(true);
    expect(isPendingDispatchListStatus("CANCEL_PENDING")).toBe(true);
    expect(isPendingDispatchListStatus("CANCELLED")).toBe(false);
    expect(isPendingDispatchListStatus("FULLY_DISPATCHED")).toBe(false);
    expect(isPendingDispatchListStatus("CLOSED_PARTIAL")).toBe(false);
  });

  it("blocks pending-dispatch actions while a draft DC is open", () => {
    expect(canRecordQueuedDispatchOnPi({ status: "BOOKED", hasOpenDispatchDraft: false })).toBe(
      true,
    );
    expect(canRecordQueuedDispatchOnPi({ status: "BOOKED", hasOpenDispatchDraft: true })).toBe(
      false,
    );
    expect(
      canRequestCancelFromPendingDispatch({ status: "BOOKED", hasOpenDispatchDraft: true }),
    ).toBe(false);
    expect(
      canRequestCancelFromPendingDispatch({ status: "BOOKED", hasOpenDispatchDraft: false }),
    ).toBe(true);
    expect(
      canRequestCancelFromPendingDispatch({
        status: "PARTIALLY_DISPATCHED",
        hasOpenDispatchDraft: false,
      }),
    ).toBe(false);
    expect(
      canCloseFromPendingDispatch({
        status: "PARTIALLY_DISPATCHED",
        hasOpenDispatchDraft: false,
      }),
    ).toBe(true);
    expect(
      canCloseFromPendingDispatch({
        status: "PARTIALLY_DISPATCHED",
        hasOpenDispatchDraft: true,
      }),
    ).toBe(false);
    expect(canCloseFromPendingDispatch({ status: "BOOKED", hasOpenDispatchDraft: false })).toBe(
      false,
    );
  });

  it("allows historic dispatch dates only in this month and last month", () => {
    const asOf = new Date("2026-09-07T08:00:00+05:30");
    expect(historicDispatchDateWindow(asOf)).toEqual({
      min: "2026-08-01",
      max: "2026-09-07",
    });
    expect(isHistoricDispatchDateAllowed("2026-08-01", asOf)).toBe(true);
    expect(isHistoricDispatchDateAllowed("2026-09-07", asOf)).toBe(true);
    expect(isHistoricDispatchDateAllowed("2026-07-31", asOf)).toBe(false);
    expect(isHistoricDispatchDateAllowed("2026-09-08", asOf)).toBe(false);

    const january = new Date("2026-01-15T08:00:00+05:30");
    expect(historicDispatchDateWindow(january)).toEqual({
      min: "2025-12-01",
      max: "2026-01-15",
    });
    expect(daysOnPendingDispatch("2026-09-01", "2026-09-07")).toBe(6);
  });

  it("caps edited payment amount to outstanding plus the current payment", () => {
    expect(maxPaymentAmountOnEdit(100000, 40000, 10000)).toBe(70000);
    expect(maxPaymentAmountOnEdit(100000, 100000, 25000)).toBe(25000);
  });

  it("marks booked PIs ready for dispatch when outstanding is under ₹10", () => {
    expect(isReadyForDispatch("BOOKED", 0)).toBe(true);
    expect(isReadyForDispatch("BOOKED", 9.99)).toBe(true);
    expect(isReadyForDispatch("BOOKED", 10)).toBe(false);
    expect(isReadyForDispatch("PARTIALLY_DISPATCHED", 0)).toBe(true);
    expect(isReadyForDispatch("PARTIALLY_DISPATCHED", 5)).toBe(true);
    expect(isReadyForDispatch("ISSUED", 0)).toBe(false);
    expect(isReadyForDispatch("CLOSED_PARTIAL", 0)).toBe(false);
  });

  it("allows dispatch with approved credit when outstanding remains", () => {
    expect(isReadyForDispatch("BOOKED", 50000, { hasApprovedCredit: true })).toBe(true);
    expect(isReadyForDispatch("BOOKED", 50000, { hasApprovedCredit: false })).toBe(false);
    expect(isReadyForDispatch("ISSUED", 50000, { hasApprovedCredit: true })).toBe(false);
  });

  it("allows booking with approved credit when advance is not met", () => {
    expect(canRequestBooking(100000, 0, undefined, { hasApprovedCredit: true })).toBe(true);
    expect(canRequestBooking(100000, 10000, undefined, { hasApprovedCredit: true })).toBe(true);
    expect(canRequestBooking(100000, 0, undefined, { hasApprovedCredit: false })).toBe(false);
    expect(
      canRequestBooking(100000, 0, { allowed: false, requiredPaymentPercent: 50 }, {
        hasApprovedCredit: true,
      }),
    ).toBe(false);
  });

  it("computes days until committed dispatch and early-approval need", () => {
    expect(daysUntilCommittedDispatch("2026-08-05", "2026-07-30")).toBe(6);
    expect(daysUntilCommittedDispatch("2026-07-30", "2026-07-30")).toBe(0);
    expect(daysUntilCommittedDispatch("2026-07-28", "2026-07-30")).toBe(-2);
    expect(needsEarlyDispatchTodayApproval("2026-08-05", "2026-07-30")).toBe(true);
    expect(needsEarlyDispatchTodayApproval("2026-07-30", "2026-07-30")).toBe(false);
  });

  it("keeps dispatch today active for 48 hours from the mark if not dispatched", () => {
    const markedAt = new Date("2026-09-06T10:00:00.000Z");
    expect(getDispatchTodayCutoff(new Date("2026-09-08T10:00:00.000Z")).toISOString()).toBe(
      "2026-09-06T10:00:00.000Z",
    );
    expect(
      isDispatchTodayActive("2026-09-06", new Date("2026-09-06T10:00:00.000Z"), markedAt),
    ).toBe(true);
    expect(
      isDispatchTodayActive("2026-09-06", new Date("2026-09-07T10:00:00.000Z"), markedAt),
    ).toBe(true);
    expect(
      isDispatchTodayActive("2026-09-06", new Date("2026-09-08T09:59:59.000Z"), markedAt),
    ).toBe(true);
    expect(
      isDispatchTodayActive("2026-09-06", new Date("2026-09-08T10:00:00.000Z"), markedAt),
    ).toBe(false);

    expect(isDispatchTodayActive("2026-07-30", "2026-07-30")).toBe(true);
    expect(isDispatchTodayActive("2026-07-29", "2026-07-30")).toBe(true);
    expect(isDispatchTodayActive("2026-07-28", "2026-07-30")).toBe(false);
  });

  it("builds a single clear approval message for early and stock transfer", () => {
    const both = buildDispatchTodayApprovalCopy({
      daysUntil: 3,
      needsEarly: true,
      fromCompanyCode: "ISE",
    });
    expect(both.title).toBe("Early dispatch & stock transfer approval needed");
    expect(both.remarks).toContain("Early dispatch approval (3 day(s) before committed delivery)");
    expect(both.remarks).toContain("Stock transfer approval from ISE");
    expect(both.remarks).toContain("; ");

    expect(
      formatDispatchTodayApprovalMessage("PCMV-PI-26-27-00045", {
        daysUntil: 3,
        needsEarly: true,
        fromCompanyCode: "ISE",
      }),
    ).toContain("early dispatch and stock transfer");

    expect(
      formatDispatchTodayConfirmationMessage({
        daysUntil: 3,
        needsEarly: true,
        fromCompanyCode: "ISE",
        committedDate: "2026-08-08",
      }),
    ).toMatch(/committed delivery is after 3 day\(s\) \(2026-08-08\).*stock will be transferred from ISE/i);

    const earlyOnly = buildDispatchTodayApprovalCopy({
      daysUntil: 3,
      needsEarly: true,
      fromCompanyCode: null,
    });
    expect(earlyOnly.title).toBe("Early dispatch approval needed");
    expect(earlyOnly.remarks).not.toContain("Stock transfer");

    const stockOnly = buildDispatchTodayApprovalCopy({
      daysUntil: 0,
      needsEarly: false,
      fromCompanyCode: "ISE",
    });
    expect(stockOnly.title).toBe("Stock transfer approval needed");
    expect(stockOnly.remarks).toBe("Stock transfer approval from ISE");
  });

  it("uses PI terms before quotation and legacy defaults", () => {
    expect(
      resolveBookingRequirement(
        { requiredPaymentPercent: 80 },
        { requiredPaymentPercent: 60 },
      ).requiredPaymentPercent,
    ).toBe(80);
    expect(
      resolveBookingRequirement({
        deliveryTermMode: "ADVANCE_BOOKING",
        bookingAllowed: true,
        requiredPaymentPercent: 30,
      }).requiredPaymentPercent,
    ).toBe(30);
    expect(resolveBookingRequirement({}).requiredPaymentPercent).toBe(50);
  });

  it("requires full payment for ready stock within ₹10 tolerance", () => {
    const requirement = resolveBookingRequirement({
      deliveryTermMode: "READY_STOCK",
      bookingAllowed: true,
      requiredPaymentPercent: 50,
    });
    expect(requirement.requiredPaymentPercent).toBe(100);
    expect(canRequestBooking(100000, 99991, requirement)).toBe(true);
    expect(canRequestBooking(100000, 99990, requirement)).toBe(false);
  });

  it("blocks subject-to-availability and unapproved legacy terms", () => {
    expect(
      resolveBookingRequirement({
        deliveryTermMode: "SUBJECT_TO_AVAILABILITY",
        bookingAllowed: true,
      }).allowed,
    ).toBe(false);
    expect(resolveBookingRequirement({ deliveryTermMode: "LEGACY" }).allowed).toBe(false);
    expect(
      resolveBookingRequirement({
        deliveryTermMode: "LEGACY",
        bookingAllowed: true,
      }).allowed,
    ).toBe(true);
  });
});

describe("proforma invoice permissions", () => {
  it("allows sales and accounts to view", () => {
    expect(canViewProformaInvoices([ROLES.SALES_EXECUTIVE])).toBe(true);
    expect(canViewProformaInvoices([ROLES.ACCOUNTS])).toBe(true);
    expect(canViewProformaInvoices([ROLES.PURCHASE])).toBe(false);
  });

  it("allows sales to manage and record payments", () => {
    expect(canManageProformaInvoices([ROLES.SALES_EXECUTIVE])).toBe(true);
    expect(canRecordPayments([ROLES.ACCOUNTS])).toBe(true);
    expect(canRecordPayments([ROLES.SALES_EXECUTIVE])).toBe(true);
  });

  it("allows manager to approve booking", () => {
    expect(canApproveBooking([ROLES.SALES_MANAGER])).toBe(true);
    expect(canApproveBooking([ROLES.SALES_EXECUTIVE])).toBe(false);
  });

  it("allows sales to mark dispatch today and managers to approve early", () => {
    expect(canMarkDispatchToday([ROLES.SALES_EXECUTIVE])).toBe(true);
    expect(canMarkDispatchToday([ROLES.SALES_MANAGER])).toBe(true);
    expect(canMarkDispatchToday([ROLES.WAREHOUSE])).toBe(false);
    expect(canApproveDispatchToday([ROLES.SALES_MANAGER])).toBe(true);
    expect(canApproveDispatchToday([ROLES.SALES_EXECUTIVE])).toBe(false);
  });

  it("allows sales to close a partially dispatched PI", () => {
    expect(canClosePartialPi([ROLES.SALES_EXECUTIVE])).toBe(true);
    expect(canClosePartialPi([ROLES.SALES_MANAGER])).toBe(true);
    expect(canClosePartialPi([ROLES.WAREHOUSE])).toBe(false);
    expect(canClosePartialPi([ROLES.ACCOUNTS])).toBe(false);
  });

  it("limits the pending dispatch page to sales roles", () => {
    expect(canViewPendingDispatches([ROLES.SALES_EXECUTIVE])).toBe(true);
    expect(canRecordQueuedDispatch([ROLES.SALES_EXECUTIVE])).toBe(true);
    expect(canViewPendingDispatches([ROLES.WAREHOUSE])).toBe(false);
    expect(canViewPendingDispatches([ROLES.ACCOUNTS])).toBe(false);
  });

  it("allows sales to recall dispatch today", () => {
    expect(canRecallDispatchToday([ROLES.SALES_EXECUTIVE])).toBe(true);
    expect(canRecallDispatchToday([ROLES.SALES_MANAGER])).toBe(true);
    expect(canRecallDispatchToday([ROLES.WAREHOUSE])).toBe(false);
  });
});

describe("cross-company booking stock decision", () => {
  const shortage = [
    {
      productId: "p1",
      displayName: "Modules - Waaree - TOPCon N-DCR - 580 Wp",
      requiredQty: 2,
      localProjectedAvailable: 0,
      shortageQty: 2,
    },
  ];

  it("allows booking when local projected stock is enough", () => {
    expect(
      resolveBookingStockDecision({
        shortages: [],
        coveringCompanyCodes: [],
        allowCrossCompanyShortfall: false,
      }),
    ).toBe("OK");
  });

  it("requires approval when another company can cover the shortfall", () => {
    expect(
      resolveBookingStockDecision({
        shortages: shortage,
        coveringCompanyCodes: ["ISE"],
        allowCrossCompanyShortfall: false,
      }),
    ).toBe("NEED_APPROVAL");
  });

  it("allows approved booking when another company covers the shortfall", () => {
    expect(
      resolveBookingStockDecision({
        shortages: shortage,
        coveringCompanyCodes: ["ISE"],
        allowCrossCompanyShortfall: true,
      }),
    ).toBe("OK");
  });

  it("blocks booking when no company can cover the shortfall", () => {
    expect(
      resolveBookingStockDecision({
        shortages: shortage,
        coveringCompanyCodes: [],
        allowCrossCompanyShortfall: true,
      }),
    ).toBe("UNAVAILABLE");
  });
});

describe("booking coverage projection window", () => {
  it("extends the ETA look-ahead end date through pending incoming max dates", () => {
    expect(
      resolveCoverageProjectionEndDate("2026-08-05", [
        "2026-08-08",
        null,
        "2026-08-06",
      ]),
    ).toBe("2026-08-08");
    expect(resolveCoverageProjectionEndDate("2026-08-05", [])).toBe(
      "2026-08-05",
    );
  });

  it("does not inflate shortage when projected stock is already negative", () => {
    expect(bookingShortageQty(54, -708)).toBe(54);
    expect(bookingShortageQty(54, 10)).toBe(44);
    expect(bookingShortageQty(54, 100)).toBe(0);
  });
});

describe("booking day net available check", () => {
  it("blocks when physical − reserved − request + incoming goes negative", () => {
    // projectedAvailableOnDay already = Physical − Reserved + Incoming_on_day
    expect(bookingNetAvailableAfterRequest(10, 15)).toBe(-5);
    expect(isBookingStockInsufficient(bookingNetAvailableAfterRequest(10, 15))).toBe(
      true,
    );
    expect(isBookingStockInsufficient(bookingNetAvailableAfterRequest(15, 15))).toBe(
      false,
    );
    expect(isBookingStockInsufficient(bookingNetAvailableAfterRequest(20, 15))).toBe(
      false,
    );
  });

  it("computes calendar days until incoming stock", () => {
    expect(calendarDaysBetween("2026-10-23", "2026-10-28")).toBe(5);
    expect(calendarDaysBetween("2026-10-23", "2026-10-24")).toBe(1);
  });

  it("formats no-stock message with incoming ETA when known", () => {
    expect(
      formatInsufficientProjectedStockMessage({
        product: "Module A",
        shortage: 12,
        earliestAvailableDate: "2026-10-28",
        daysUntilAvailable: 5,
      }),
    ).toBe(
      "No stock available for Module A across ISE and PCMV. Stock expected in 5 days (2026-10-28).",
    );
    expect(
      formatInsufficientProjectedStockMessage({
        product: "Module A",
        shortage: 12,
        earliestAvailableDate: "2026-10-24",
        daysUntilAvailable: 1,
      }),
    ).toBe(
      "No stock available for Module A across ISE and PCMV. Stock expected in 1 day (2026-10-24).",
    );
    expect(
      formatInsufficientProjectedStockMessage({
        product: "Module A",
        shortage: 12,
      }),
    ).toBe("No stock available for Module A across ISE and PCMV. Short by 12.");
  });

  it("excludes Projects warehouse from sales booking stock", () => {
    expect(isSalesBookingExcludedWarehouse("JAL-PRJ")).toBe(true);
    expect(isSalesBookingExcludedWarehouse("jal-prj")).toBe(true);
    expect(isSalesBookingExcludedWarehouse("JAL-HO")).toBe(false);
  });

  it("sums ISE and PCMV projected availability by date", () => {
    const day = (
      date: string,
      projectedAvailableQuantity: number,
    ): InventoryProjectionDay => ({
      date,
      openingQuantity: projectedAvailableQuantity,
      incomingQuantity: 0,
      outgoingQuantity: 0,
      netEventQuantity: 0,
      projectedAvailableQuantity,
      events: [],
    });
    const merged = mergeProjectedAvailableByDate([
      [day("2026-10-23", 10), day("2026-10-24", 8)],
      [day("2026-10-23", 5), day("2026-10-24", 12)],
    ]);
    expect(merged.map((row) => row.projectedAvailableQuantity)).toEqual([
      15, 20,
    ]);
  });

  it("round-trips insufficient stock error encoding", () => {
    const encoded = encodeInsufficientProjectedStockError({
      productId: "p1",
      displayName: "Module A",
      requiredQty: 20,
      localProjectedAvailable: 8,
      shortageQty: 12,
      earliestAvailableDate: "2026-10-28",
      daysUntilAvailable: 5,
    });
    expect(parseInsufficientProjectedStockError(encoded)).toEqual({
      product: "Module A",
      shortage: 12,
      earliestAvailableDate: "2026-10-28",
      daysUntilAvailable: 5,
    });
    expect(
      parseInsufficientProjectedStockError(
        "INSUFFICIENT_PROJECTED_STOCK|Module A|12",
      ),
    ).toEqual({
      product: "Module A",
      shortage: 12,
      earliestAvailableDate: null,
      daysUntilAvailable: null,
    });
  });
});

describe("partially dispatched PI edit rules", () => {
  const existing = [{ id: "i1", productId: "dcr580", dispatchedQty: 36 }];

  it("blocks reducing a line below its dispatched qty", () => {
    expect(() => planPiEditLines(existing, [{ productId: "dcr580", qty: 35 }])).toThrow(
      "QTY_BELOW_DISPATCHED|dcr580|36",
    );
  });

  it("allows reducing to exactly the dispatched qty and adding a new product", () => {
    const plan = planPiEditLines(existing, [
      { productId: "dcr580", qty: 36 },
      { productId: "dcr585", qty: 36 },
    ]);
    expect(plan.updates).toEqual([{ itemId: "i1", proposedIndex: 0 }]);
    expect(plan.createProposedIndexes).toEqual([1]);
    expect(plan.deleteItemIds).toEqual([]);
  });

  it("blocks removing or swapping a dispatched line", () => {
    expect(() => planPiEditLines(existing, [{ productId: "dcr585", qty: 72 }])).toThrow(
      "DISPATCHED_LINE_REMOVED|dcr580",
    );
  });

  it("lets undispatched lines of a multi-line PI be edited or dropped", () => {
    const plan = planPiEditLines(
      [
        { id: "i1", productId: "a", dispatchedQty: 10 },
        { id: "i2", productId: "b", dispatchedQty: 0 },
      ],
      [{ productId: "a", qty: 20 }],
    );
    expect(plan.updates).toEqual([{ itemId: "i1", proposedIndex: 0 }]);
    expect(plan.deleteItemIds).toEqual(["i2"]);
  });

  it("reports only increases and new lines as needing fresh booking", () => {
    const added = piEditAddedQtyByProduct(
      [
        { productId: "a", qty: 72 },
        { productId: "b", qty: 10 },
      ],
      [
        { productId: "a", qty: 60 },
        { productId: "b", qty: 15 },
        { productId: "c", qty: 36 },
      ],
    );
    expect([...added.entries()]).toEqual([
      ["b", 5],
      ["c", 36],
    ]);
  });
});
