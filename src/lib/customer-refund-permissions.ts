import type { PrismaClient } from "@prisma/client";
import type { Session } from "next-auth";
import type { CustomerRefundStatus } from "@prisma/client";
import { ROLES, hasRole, isSuperAdmin } from "@/lib/rbac";
import { getSessionCompanyIds } from "@/lib/session";

/** Raise a refund request. */
const REQUEST_ROLES = [ROLES.SUPER_ADMIN, ROLES.SALES_EXECUTIVE] as const;

/** Stage 1: Sales Manager approves a submitted refund. */
const SALES_MANAGER_APPROVE_ROLES = [ROLES.SUPER_ADMIN, ROLES.SALES_MANAGER] as const;

/**
 * Stage 2: Accounts approves after the Sales Manager. Processing (money movement)
 * is only possible once Accounts has approved.
 */
const ACCOUNTS_APPROVE_ROLES = [ROLES.SUPER_ADMIN, ROLES.ACCOUNTS] as const;

/** Accounts execution stage. */
const PROCESS_ROLES = [ROLES.SUPER_ADMIN, ROLES.ACCOUNTS] as const;

/** Anyone who may open the module at all. */
const VIEW_ROLES = [
  ROLES.SUPER_ADMIN,
  ROLES.SALES_MANAGER,
  ROLES.SALES_EXECUTIVE,
  ROLES.ACCOUNTS,
] as const;

/** See every refund, not just own requests. */
const VIEW_ALL_ROLES = [
  ROLES.SUPER_ADMIN,
  ROLES.SALES_MANAGER,
  ROLES.ACCOUNTS,
] as const;

export function canAccessRefundsModule(userRoles: string[]): boolean {
  return hasRole(userRoles, [...VIEW_ROLES]);
}

export function canRequestRefund(userRoles: string[]): boolean {
  return hasRole(userRoles, [...REQUEST_ROLES]);
}

export function canViewAllRefunds(userRoles: string[]): boolean {
  return hasRole(userRoles, [...VIEW_ALL_ROLES]);
}

/** Holds at least one approval stage (used for module navigation and inbox). */
export function canApproveRefund(userRoles: string[]): boolean {
  return (
    hasRole(userRoles, [...SALES_MANAGER_APPROVE_ROLES]) ||
    hasRole(userRoles, [...ACCOUNTS_APPROVE_ROLES])
  );
}

/** Can decide a refund sitting in the given status. */
export function canApproveRefundAtStage(
  userRoles: string[],
  status: CustomerRefundStatus,
): boolean {
  if (status === "PENDING_APPROVAL") {
    return hasRole(userRoles, [...SALES_MANAGER_APPROVE_ROLES]);
  }
  if (status === "PENDING_ACCOUNTS") {
    return hasRole(userRoles, [...ACCOUNTS_APPROVE_ROLES]);
  }
  return false;
}

/** Approval queue statuses this user is responsible for. */
export function refundApprovalQueueStatuses(userRoles: string[]): CustomerRefundStatus[] {
  const statuses: CustomerRefundStatus[] = [];
  if (hasRole(userRoles, [...SALES_MANAGER_APPROVE_ROLES])) statuses.push("PENDING_APPROVAL");
  if (hasRole(userRoles, [...ACCOUNTS_APPROVE_ROLES])) statuses.push("PENDING_ACCOUNTS");
  return statuses;
}

/** Either approval stage may send a refund back for correction. */
export function canReturnRefundForCorrection(userRoles: string[]): boolean {
  return canApproveRefund(userRoles);
}

export function canProcessRefund(userRoles: string[]): boolean {
  return hasRole(userRoles, [...PROCESS_ROLES]);
}

/** Verifying a payment code is part of raising a request. */
export function canVerifyRefundPayment(userRoles: string[]): boolean {
  return canRequestRefund(userRoles);
}

/**
 * Only the requester (or a Super Admin) may cancel, and only before execution.
 * Status is checked in the service; this is the role gate.
 */
export function canCancelRefund(
  userRoles: string[],
  requestedById: string,
  actorUserId: string,
): boolean {
  if (isSuperAdmin(userRoles)) return true;
  return canRequestRefund(userRoles) && requestedById === actorUserId;
}

/** Edit a draft request. Same rule as cancel. */
export function canEditRefundDraft(
  userRoles: string[],
  requestedById: string,
  actorUserId: string,
): boolean {
  if (isSuperAdmin(userRoles)) return true;
  return canRequestRefund(userRoles) && requestedById === actorUserId;
}

/**
 * Refunds are common to both firms. Super Admin sees every active company;
 * everyone else is limited to their assigned companies.
 */
export async function getAccessibleRefundCompanyIds(
  prisma: PrismaClient,
  session: Session,
): Promise<string[]> {
  if (isSuperAdmin(session.user?.roles ?? [])) {
    const companies = await prisma.company.findMany({
      where: { isActive: true },
      select: { id: true },
    });
    return companies.map((company) => company.id);
  }
  return getSessionCompanyIds(session);
}

export function canAccessRefundCompany(
  allowedCompanyIds: string[],
  companyId: string,
): boolean {
  return allowedCompanyIds.includes(companyId);
}

export { isSuperAdmin };
