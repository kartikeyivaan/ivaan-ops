import { canApproveDispatchCancel } from "@/lib/dispatch-permissions";
import { canApproveRefund } from "@/lib/customer-refund-permissions";
import { canApproveCustomerDeletion } from "@/lib/customer-permissions";
import { canApproveOpeningStock } from "@/lib/inventory-audit-permissions";
import {
  canApproveIncomingLotEdit,
  canApprovePanelDamage,
} from "@/lib/inventory-permissions";
import {
  canApproveBooking,
  canApproveDispatchToday,
  canApprovePiCancel,
  canApprovePiCredit,
} from "@/lib/pi-permissions";
import { canApproveProjectProposals } from "@/lib/project-proposal-permissions";
import { canApproveProductRateChange } from "@/lib/product-rate-change-permissions";
import { canApproveQuotationPricing } from "@/lib/quotation-permissions";
import { ROLES, type RoleName } from "@/lib/rbac";

/** Roles that can approve at least one workflow. */
export const APPROVALS_INBOX_ROLES: RoleName[] = [
  ROLES.SUPER_ADMIN,
  ROLES.SALES_MANAGER,
  ROLES.PROJECTS_MANAGER,
  ROLES.PURCHASE,
  ROLES.ACCOUNTS,
  ROLES.HR,
];

/**
 * HR and reporting managers of attendance employees may open the inbox; the
 * listing itself only returns attendance items they may decide. Pass
 * `isAttendanceManager` (see isAttendanceReportingManager) for non-HR managers.
 */
export function canAccessApprovalsInbox(
  userRoles: string[],
  opts: { isAttendanceManager?: boolean } = {},
): boolean {
  return (
    opts.isAttendanceManager === true ||
    userRoles.includes(ROLES.HR) ||
    canApproveAnyWorkflow(userRoles)
  );
}

/** Approval workflows other than attendance requests (these need an active company). */
export function canApproveAnyWorkflow(userRoles: string[]): boolean {
  return (
    canApproveQuotationPricing(userRoles) ||
    canApproveBooking(userRoles) ||
    canApproveDispatchToday(userRoles) ||
    canApproveDispatchCancel(userRoles) ||
    canApprovePiCancel(userRoles) ||
    canApprovePiCredit(userRoles) ||
    canApproveProjectProposals(userRoles) ||
    canApproveOpeningStock(userRoles) ||
    canApprovePanelDamage(userRoles) ||
    canApproveIncomingLotEdit(userRoles) ||
    canApproveProductRateChange(userRoles) ||
    canApproveRefund(userRoles) ||
    canApproveCustomerDeletion(userRoles)
  );
}
