import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";

vi.mock("@/lib/audit", () => ({ writeAuditLogTx: vi.fn() }));
vi.mock("@/lib/notification-service", () => ({
  notifyCustomerDeletionApprovalNeeded: vi.fn(),
  notifyCustomerDeletionDecided: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import {
  approveCustomerDeletion,
  describeCustomerDeletionError,
  rejectCustomerDeletion,
  requestCustomerDeletion,
  withdrawCustomerDeletion,
} from "@/lib/customer-deletion-service";
import {
  canApproveCustomerDeletion,
  canRequestCustomerDeletion,
} from "@/lib/customer-permissions";
import { notifyCustomerDeletionDecided } from "@/lib/notification-service";
import { ROLES } from "@/lib/rbac";

type Customer = { id: string; customerName: string; status: "ACTIVE" | "INACTIVE" };
type Request = {
  id: string;
  customerId: string;
  status: "PENDING" | "APPROVED" | "REJECTED" | "WITHDRAWN";
  reason: string;
  requestedById: string;
  decidedById?: string;
  rejectionReason?: string;
};

/** Minimal in-memory stand-in for the Prisma calls the service makes. */
function fakePrisma(customers: Customer[], requests: Request[] = []) {
  const db = { customers, requests };
  const tx = {
    customer: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        db.customers.find((c) => c.id === where.id) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Partial<Customer> }) => {
        const customer = db.customers.find((c) => c.id === where.id)!;
        Object.assign(customer, data);
        return { ...customer };
      },
    },
    customerDeletionRequest: {
      findFirst: async ({ where }: { where: { customerId: string; status: string } }) =>
        db.requests.find((r) => r.customerId === where.customerId && r.status === where.status) ??
        null,
      findUnique: async ({ where }: { where: { id: string } }) => {
        const request = db.requests.find((r) => r.id === where.id);
        if (!request) return null;
        return { ...request, customer: db.customers.find((c) => c.id === request.customerId)! };
      },
      create: async ({ data }: { data: Omit<Request, "id" | "status"> }) => {
        const created: Request = { id: `req-${db.requests.length + 1}`, status: "PENDING", ...data };
        db.requests.push(created);
        return created;
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: string; status: string };
        data: Partial<Request>;
      }) => {
        const request = db.requests.find((r) => r.id === where.id && r.status === where.status);
        if (!request) return { count: 0 };
        Object.assign(request, data);
        return { count: 1 };
      },
    },
  };
  const prisma = {
    ...tx,
    $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx),
  } as unknown as PrismaClient;
  return { prisma, db };
}

const active = (): Customer => ({ id: "c1", customerName: "Acme Solar", status: "ACTIVE" });

describe("customer deletion permissions", () => {
  it("lets sales request and only Super Admins approve", () => {
    expect(canRequestCustomerDeletion([ROLES.SALES_EXECUTIVE])).toBe(true);
    expect(canRequestCustomerDeletion([ROLES.SALES_MANAGER])).toBe(true);
    expect(canRequestCustomerDeletion([ROLES.WAREHOUSE])).toBe(false);
    expect(canApproveCustomerDeletion([ROLES.SUPER_ADMIN])).toBe(true);
    expect(canApproveCustomerDeletion([ROLES.SALES_MANAGER])).toBe(false);
    expect(canApproveCustomerDeletion([ROLES.SALES_EXECUTIVE])).toBe(false);
  });
});

describe("customer deletion workflow", () => {
  beforeEach(() => vi.clearAllMocks());

  it("creates a pending request and leaves the customer active", async () => {
    const { prisma, db } = fakePrisma([active()]);
    await requestCustomerDeletion(prisma, {
      customerId: "c1",
      reason: "  Duplicate  ",
      requestedById: "se1",
    });
    expect(db.requests).toHaveLength(1);
    expect(db.requests[0]).toMatchObject({ status: "PENDING", reason: "Duplicate" });
    expect(db.customers[0].status).toBe("ACTIVE");
  });

  it("refuses a second pending request, an inactive customer and a blank reason", async () => {
    const { prisma } = fakePrisma(
      [active(), { id: "c2", customerName: "Old Co", status: "INACTIVE" }],
      [{ id: "r1", customerId: "c1", status: "PENDING", reason: "x", requestedById: "se1" }],
    );
    await expect(
      requestCustomerDeletion(prisma, { customerId: "c1", reason: "again", requestedById: "se1" }),
    ).rejects.toThrow("DELETION_ALREADY_PENDING");
    await expect(
      requestCustomerDeletion(prisma, { customerId: "c2", reason: "gone", requestedById: "se1" }),
    ).rejects.toThrow("CUSTOMER_ALREADY_INACTIVE");
    await expect(
      requestCustomerDeletion(prisma, { customerId: "c1", reason: "   ", requestedById: "se1" }),
    ).rejects.toThrow("REASON_REQUIRED");
  });

  it("approval marks the customer inactive and tells the requester", async () => {
    const { prisma, db } = fakePrisma(
      [active()],
      [{ id: "r1", customerId: "c1", status: "PENDING", reason: "Closed", requestedById: "se1" }],
    );
    await approveCustomerDeletion(prisma, { requestId: "r1", decidedById: "sa1" });
    expect(db.customers[0].status).toBe("INACTIVE");
    expect(db.requests[0]).toMatchObject({ status: "APPROVED", decidedById: "sa1" });
    expect(notifyCustomerDeletionDecided).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: "se1", approved: true }),
    );
    await expect(
      approveCustomerDeletion(prisma, { requestId: "r1", decidedById: "sa1" }),
    ).rejects.toThrow("REQUEST_NOT_PENDING");
  });

  it("rejection keeps the customer active and records the reason", async () => {
    const { prisma, db } = fakePrisma(
      [active()],
      [{ id: "r1", customerId: "c1", status: "PENDING", reason: "Closed", requestedById: "se1" }],
    );
    await rejectCustomerDeletion(prisma, {
      requestId: "r1",
      decidedById: "sa1",
      reason: "Still ordering",
    });
    expect(db.customers[0].status).toBe("ACTIVE");
    expect(db.requests[0]).toMatchObject({ status: "REJECTED", rejectionReason: "Still ordering" });
  });

  it("only the requester or a Super Admin can withdraw", async () => {
    const { prisma, db } = fakePrisma(
      [active()],
      [{ id: "r1", customerId: "c1", status: "PENDING", reason: "Closed", requestedById: "se1" }],
    );
    await expect(
      withdrawCustomerDeletion(prisma, { requestId: "r1", userId: "se2", isSuperAdmin: false }),
    ).rejects.toThrow("NOT_REQUESTER");
    await withdrawCustomerDeletion(prisma, { requestId: "r1", userId: "se1", isSuperAdmin: false });
    expect(db.requests[0].status).toBe("WITHDRAWN");
    expect(db.customers[0].status).toBe("ACTIVE");
  });

  it("maps service errors to HTTP responses", () => {
    expect(describeCustomerDeletionError(new Error("DELETION_ALREADY_PENDING"))).toMatchObject({
      status: 409,
    });
    expect(describeCustomerDeletionError(new Error("SOMETHING_ELSE"))).toBeNull();
  });
});
