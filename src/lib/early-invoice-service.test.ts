import { describe, expect, it, vi } from "vitest";
import {
  DocumentationStatus,
  EarlyInvoiceStatus,
  InvoiceHandoverStatus,
  PiCreditStatus,
  type Prisma,
  type PrismaClient,
} from "@prisma/client";
import {
  applyEarlyInvoiceOnDispatch,
  assertEarlyInvoiceQtyUnchanged,
  requestEarlyInvoice,
  restoreEarlyInvoiceOnDispatchCancel,
} from "@/lib/early-invoice-service";
import { isDispatchTodayActive } from "@/lib/proforma-invoices";

function invoiced(qty: number, dispatchedQty = 0) {
  return {
    id: "request-1",
    status: EarlyInvoiceStatus.INVOICED,
    invoiceNumber: "INV-7",
    invoiceDate: new Date("2026-12-16"),
    recordedById: "accounts-1",
    recordedAt: new Date("2026-12-16"),
    vehicleNo: "PB 08 AB 1234",
    lines: [{ id: "line-1", piItemId: "item-1", qty, dispatchedQty }],
    proformaInvoice: { piNo: "PI-1", salesUser: { name: "Asha" } },
  };
}

function mockTx(requests: unknown[], handover: unknown = null) {
  return {
    earlyInvoiceRequest: {
      findMany: vi.fn(async () => requests),
      update: vi.fn(async () => ({})),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    earlyInvoiceLine: { update: vi.fn(async () => ({})) },
    invoiceHandover: {
      create: vi.fn(async ({ data }) => ({ id: "handover-1", ...data })),
      findUnique: vi.fn(async () => handover),
      update: vi.fn(async () => ({})),
    },
    documentationRecord: { create: vi.fn(async () => ({})) },
    user: { findMany: vi.fn(async () => [{ id: "accounts-1" }]) },
    notification: { createMany: vi.fn(async () => ({ count: 1 })) },
  };
}

function dispatch(tx: ReturnType<typeof mockTx>, qty: number, vehicleNo = "pb08ab1234") {
  return applyEarlyInvoiceOnDispatch(tx as unknown as Prisma.TransactionClient, {
    companyId: "company-1",
    piId: "pi-1",
    dispatchId: "dc-1",
    customerId: "customer-1",
    dcNo: "DC-1",
    vehicleNo,
    performedById: "warehouse-1",
    dispatchedByItem: new Map([["item-1", qty]]),
    creditStatus: PiCreditStatus.NONE,
    productNames: ["Waaree 590W DCR"],
  });
}

const createdHandover = (tx: ReturnType<typeof mockTx>) =>
  tx.invoiceHandover.create.mock.calls[0]![0].data;

describe("applyEarlyInvoiceOnDispatch", () => {
  it("leaves the ordinary flow alone when nothing was invoiced early", async () => {
    const tx = mockTx([]);
    expect(await dispatch(tx, 10)).toBe(false);
    expect(tx.invoiceHandover.create).not.toHaveBeenCalled();
  });

  it("records the early invoice and starts documentation on an exact dispatch", async () => {
    const tx = mockTx([invoiced(10)]);
    expect(await dispatch(tx, 10)).toBe(true);
    expect(createdHandover(tx)).toMatchObject({
      status: InvoiceHandoverStatus.INVOICE_RECORDED,
      invoiceNumber: "INV-7",
      correctionNote: null,
      earlyInvoiceQty: { "item-1": 10 },
    });
    expect(tx.documentationRecord.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: DocumentationStatus.PENDING }),
      }),
    );
    expect(tx.earlyInvoiceRequest.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: EarlyInvoiceStatus.COMPLETED } }),
    );
    // Same vehicle written differently is not a change.
    expect(tx.notification.createMany).not.toHaveBeenCalled();
  });

  it("flags a short dispatch with the sales executive's name", async () => {
    const tx = mockTx([invoiced(10)]);
    await dispatch(tx, 8);
    expect(createdHandover(tx).status).toBe(InvoiceHandoverStatus.CORRECTION_REQUIRED);
    expect(createdHandover(tx).correctionNote).toContain("Check with Asha");
    expect(tx.earlyInvoiceRequest.update).not.toHaveBeenCalled();
  });

  it("queues a second invoice for quantity beyond the early invoice", async () => {
    const tx = mockTx([invoiced(10)]);
    await dispatch(tx, 12);
    expect(createdHandover(tx).status).toBe(InvoiceHandoverStatus.PENDING_INVOICE);
    expect(createdHandover(tx).invoiceNumber).toBeUndefined();
    expect(createdHandover(tx).correctionNote).toContain("extra 2");
    expect(tx.documentationRecord.create).not.toHaveBeenCalled();
  });

  it("alerts Accounts when the vehicle changed", async () => {
    const tx = mockTx([invoiced(10)]);
    await dispatch(tx, 10, "HR 26 ZZ 0001");
    expect(tx.notification.createMany).toHaveBeenCalledTimes(1);
  });
});

describe("restoreEarlyInvoiceOnDispatchCancel", () => {
  it("returns the quantity to the invoice and withholds the revoke task", async () => {
    const tx = mockTx([invoiced(10, 10)], {
      id: "handover-1",
      status: InvoiceHandoverStatus.INVOICE_RECORDED,
      invoiceNumber: "INV-7",
      earlyInvoiceQty: { "item-1": 10 },
    });
    const carried = await restoreEarlyInvoiceOnDispatchCancel(
      tx as unknown as Prisma.TransactionClient,
      { dispatchId: "dc-1", dcNo: "DC-1", piId: "pi-1" },
    );
    expect(carried?.plannedByItem).toEqual(new Map([["item-1", 10]]));
    expect(tx.invoiceHandover.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: InvoiceHandoverStatus.INVOICE_CANCELLED }),
      }),
    );
  });

  it("does nothing for a challan with no early invoice", async () => {
    const tx = mockTx([], { id: "handover-1", earlyInvoiceQty: null });
    expect(
      await restoreEarlyInvoiceOnDispatchCancel(tx as unknown as Prisma.TransactionClient, {
        dispatchId: "dc-1",
        dcNo: "DC-1",
        piId: "pi-1",
      }),
    ).toBeNull();
    expect(tx.invoiceHandover.update).not.toHaveBeenCalled();
  });
});

describe("request and lock rules", () => {
  it("requires a vehicle number", async () => {
    await expect(
      requestEarlyInvoice({} as PrismaClient, {
        companyId: "company-1",
        piId: "pi-1",
        requestedById: "sales-1",
        vehicleNo: "  ",
      }),
    ).rejects.toThrow("VEHICLE_NUMBER_REQUIRED");
  });

  it("locks dispatch quantities while a request is open", async () => {
    const client = {
      earlyInvoiceRequest: { findFirst: vi.fn(async () => ({ id: "request-1" })) },
    } as unknown as PrismaClient;
    const items = [{ id: "item-1", dispatchTodayPlannedQty: 10 }];
    await expect(
      assertEarlyInvoiceQtyUnchanged(client, "pi-1", items, new Map([["item-1", 10]])),
    ).resolves.toBeUndefined();
    await expect(
      assertEarlyInvoiceQtyUnchanged(client, "pi-1", items, new Map([["item-1", 9]])),
    ).rejects.toThrow("EARLY_INVOICE_QTY_LOCKED");
  });

  it("keeps an invoiced dispatch today alive past 48 hours", () => {
    const now = new Date("2026-12-20T10:00:00Z");
    const markedAt = "2026-12-16T10:00:00Z";
    expect(isDispatchTodayActive("2026-12-16", now, markedAt)).toBe(false);
    expect(isDispatchTodayActive("2026-12-16", now, markedAt, true)).toBe(true);
  });
});
