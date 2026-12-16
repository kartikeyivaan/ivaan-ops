import {
  CustomerDeletionStatus,
  CustomerStatus,
  Prisma,
  type PrismaClient,
} from "@prisma/client";
import { writeAuditLogTx } from "@/lib/audit";
import {
  notifyCustomerDeletionApprovalNeeded,
  notifyCustomerDeletionDecided,
} from "@/lib/notification-service";

/**
 * "Deleting" a customer never removes the row: quotations, PIs, payments and
 * dispatches keep pointing at it. Approval marks the customer INACTIVE, which
 * hides it from every picker and from the default customer list.
 */

export const CUSTOMER_DELETION_ERRORS = {
  CUSTOMER_NOT_FOUND: [404, "Customer not found."],
  CUSTOMER_ALREADY_INACTIVE: [409, "This customer is already inactive."],
  DELETION_ALREADY_PENDING: [409, "A deletion request is already waiting for approval."],
  REQUEST_NOT_FOUND: [404, "Deletion request not found."],
  REQUEST_NOT_PENDING: [409, "This deletion request has already been decided."],
  NOT_REQUESTER: [403, "Only the person who raised this request can withdraw it."],
  REASON_REQUIRED: [400, "A reason is required."],
} as const satisfies Record<string, readonly [number, string]>;

export type CustomerDeletionErrorCode = keyof typeof CUSTOMER_DELETION_ERRORS;

export function describeCustomerDeletionError(
  error: unknown,
): { code: CustomerDeletionErrorCode; status: number; message: string } | null {
  if (!(error instanceof Error)) return null;
  const entry = CUSTOMER_DELETION_ERRORS[error.message as CustomerDeletionErrorCode];
  if (!entry) return null;
  return { code: error.message as CustomerDeletionErrorCode, status: entry[0], message: entry[1] };
}

const requestInclude = {
  customer: { select: { id: true, customerName: true, customerCode: true, status: true } },
  requestedBy: { select: { id: true, name: true } },
  decidedBy: { select: { id: true, name: true } },
} satisfies Prisma.CustomerDeletionRequestInclude;

export type CustomerDeletionRequestWithRelations = Prisma.CustomerDeletionRequestGetPayload<{
  include: typeof requestInclude;
}>;

export async function getPendingCustomerDeletion(
  prisma: PrismaClient,
  customerId: string,
): Promise<CustomerDeletionRequestWithRelations | null> {
  return prisma.customerDeletionRequest.findFirst({
    where: { customerId, status: CustomerDeletionStatus.PENDING },
    include: requestInclude,
  });
}

export async function getLatestCustomerDeletion(
  prisma: PrismaClient,
  customerId: string,
): Promise<CustomerDeletionRequestWithRelations | null> {
  return prisma.customerDeletionRequest.findFirst({
    where: { customerId },
    include: requestInclude,
    orderBy: { createdAt: "desc" },
  });
}

export async function listPendingCustomerDeletions(
  prisma: PrismaClient,
): Promise<CustomerDeletionRequestWithRelations[]> {
  return prisma.customerDeletionRequest.findMany({
    where: { status: CustomerDeletionStatus.PENDING },
    include: requestInclude,
    orderBy: { createdAt: "desc" },
  });
}

export async function listDecidedCustomerDeletions(
  prisma: PrismaClient,
  limit = 50,
): Promise<CustomerDeletionRequestWithRelations[]> {
  return prisma.customerDeletionRequest.findMany({
    where: {
      status: { in: [CustomerDeletionStatus.APPROVED, CustomerDeletionStatus.REJECTED] },
    },
    include: requestInclude,
    orderBy: { decidedAt: "desc" },
    take: limit,
  });
}

export async function requestCustomerDeletion(
  prisma: PrismaClient,
  input: { customerId: string; reason: string; requestedById: string; companyId?: string | null },
): Promise<CustomerDeletionRequestWithRelations> {
  const reason = input.reason.trim();
  if (!reason) throw new Error("REASON_REQUIRED");

  try {
    return await prisma.$transaction(async (tx) => {
      const customer = await tx.customer.findUnique({
        where: { id: input.customerId },
        select: { id: true, customerName: true, status: true },
      });
      if (!customer) throw new Error("CUSTOMER_NOT_FOUND");
      if (customer.status === CustomerStatus.INACTIVE) throw new Error("CUSTOMER_ALREADY_INACTIVE");

      const pending = await tx.customerDeletionRequest.findFirst({
        where: { customerId: customer.id, status: CustomerDeletionStatus.PENDING },
        select: { id: true },
      });
      if (pending) throw new Error("DELETION_ALREADY_PENDING");

      const created = await tx.customerDeletionRequest.create({
        data: { customerId: customer.id, reason, requestedById: input.requestedById },
        include: requestInclude,
      });

      await writeAuditLogTx(tx, {
        tableName: "customer_deletion_requests",
        recordId: created.id,
        action: "CREATE",
        performedBy: input.requestedById,
        companyId: input.companyId ?? null,
        reference: customer.customerName,
        reason,
      });
      await notifyCustomerDeletionApprovalNeeded(tx, {
        customerId: customer.id,
        customerName: customer.customerName,
      });

      return created;
    });
  } catch (error) {
    // Partial unique index: two requests raced for the same customer.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new Error("DELETION_ALREADY_PENDING");
    }
    throw error;
  }
}

async function loadPending(tx: Prisma.TransactionClient, requestId: string) {
  const request = await tx.customerDeletionRequest.findUnique({
    where: { id: requestId },
    include: { customer: true },
  });
  if (!request) throw new Error("REQUEST_NOT_FOUND");
  if (request.status !== CustomerDeletionStatus.PENDING) throw new Error("REQUEST_NOT_PENDING");
  return request;
}

/** Moves a PENDING request on, failing if someone else decided it first. */
async function closeRequest(
  tx: Prisma.TransactionClient,
  requestId: string,
  data: Prisma.CustomerDeletionRequestUncheckedUpdateManyInput,
) {
  const updated = await tx.customerDeletionRequest.updateMany({
    where: { id: requestId, status: CustomerDeletionStatus.PENDING },
    data,
  });
  if (updated.count !== 1) throw new Error("REQUEST_NOT_PENDING");
}

export async function approveCustomerDeletion(
  prisma: PrismaClient,
  input: { requestId: string; decidedById: string; companyId?: string | null },
) {
  return prisma.$transaction(async (tx) => {
    const request = await loadPending(tx, input.requestId);
    const decidedAt = new Date();

    await closeRequest(tx, request.id, {
      status: CustomerDeletionStatus.APPROVED,
      decidedById: input.decidedById,
      decidedAt,
    });
    const customer = await tx.customer.update({
      where: { id: request.customerId },
      data: { status: CustomerStatus.INACTIVE, updatedById: input.decidedById },
    });

    await writeAuditLogTx(tx, {
      tableName: "customers",
      recordId: customer.id,
      action: "APPROVE",
      performedBy: input.decidedById,
      companyId: input.companyId ?? null,
      oldValue: { status: request.customer.status },
      newValue: { status: customer.status },
      reference: `Customer deletion ${request.id}`,
      reason: request.reason,
    });
    await notifyCustomerDeletionDecided(tx, {
      userId: request.requestedById,
      customerId: customer.id,
      customerName: customer.customerName,
      approved: true,
    });

    return { id: request.id, customerId: customer.id, status: CustomerDeletionStatus.APPROVED };
  });
}

export async function rejectCustomerDeletion(
  prisma: PrismaClient,
  input: { requestId: string; decidedById: string; reason: string; companyId?: string | null },
) {
  const reason = input.reason.trim();
  if (!reason) throw new Error("REASON_REQUIRED");

  return prisma.$transaction(async (tx) => {
    const request = await loadPending(tx, input.requestId);
    await closeRequest(tx, request.id, {
      status: CustomerDeletionStatus.REJECTED,
      decidedById: input.decidedById,
      decidedAt: new Date(),
      rejectionReason: reason,
    });

    await writeAuditLogTx(tx, {
      tableName: "customer_deletion_requests",
      recordId: request.id,
      action: "CANCEL",
      performedBy: input.decidedById,
      companyId: input.companyId ?? null,
      reference: request.customer.customerName,
      reason: `Rejected: ${reason}`,
    });
    await notifyCustomerDeletionDecided(tx, {
      userId: request.requestedById,
      customerId: request.customerId,
      customerName: request.customer.customerName,
      approved: false,
      reason,
    });

    return { id: request.id, customerId: request.customerId, status: CustomerDeletionStatus.REJECTED };
  });
}

/** The requester (or a Super Admin) can take the request back before it is decided. */
export async function withdrawCustomerDeletion(
  prisma: PrismaClient,
  input: { requestId: string; userId: string; isSuperAdmin: boolean; companyId?: string | null },
) {
  return prisma.$transaction(async (tx) => {
    const request = await loadPending(tx, input.requestId);
    if (!input.isSuperAdmin && request.requestedById !== input.userId) {
      throw new Error("NOT_REQUESTER");
    }
    await closeRequest(tx, request.id, {
      status: CustomerDeletionStatus.WITHDRAWN,
      decidedById: input.userId,
      decidedAt: new Date(),
    });
    await writeAuditLogTx(tx, {
      tableName: "customer_deletion_requests",
      recordId: request.id,
      action: "CANCEL",
      performedBy: input.userId,
      companyId: input.companyId ?? null,
      reference: request.customer.customerName,
      reason: "Withdrawn",
    });
    return { id: request.id, customerId: request.customerId, status: CustomerDeletionStatus.WITHDRAWN };
  });
}
