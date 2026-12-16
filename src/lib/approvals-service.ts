import {
  ApprovalModuleType,
  ApprovalRequestStatus,
  CustomerRefundStatus,
  DamageReportStatus,
  DispatchStatus,
  IncomingLotChangeStatus,
  ItemApprovalStatus,
  OpeningAuditStatus,
  PiCreditStatus,
  PiEditRequestStatus,
  PrismaClient,
  ProductRateChangeBatchStatus,
  ProformaInvoiceStatus,
  ProjectProposalApprovalStatus,
  ProjectProposalStatus,
} from "@prisma/client";
import { canApproveDispatchCancel } from "@/lib/dispatch-permissions";
import { DAMAGE_CATEGORY_LABELS } from "@/lib/damage-report-constants";
import { canApproveOpeningStock } from "@/lib/inventory-audit-permissions";
import {
  canApproveIncomingLotEdit,
  canApprovePanelDamage,
} from "@/lib/inventory-permissions";
import { canApproveBooking, canApproveDispatchToday, canApprovePiCancel, canApprovePiCreditAccounts, canApprovePiCreditSm } from "@/lib/pi-permissions";
import { canApproveProjectProposals } from "@/lib/project-proposal-permissions";
import { canEditProjectMaterial } from "@/lib/project-permissions";
import { canApproveProductRateChange } from "@/lib/product-rate-change-permissions";
import { canApproveQuotationPricing } from "@/lib/quotation-permissions";
import { canApproveCustomerDeletion } from "@/lib/customer-permissions";
import {
  listDecidedCustomerDeletions,
  listPendingCustomerDeletions,
} from "@/lib/customer-deletion-service";
import {
  canApproveRefund,
  refundApprovalQueueStatuses,
} from "@/lib/customer-refund-permissions";
import { CUSTOMER_REFUND_REASON_LABELS } from "@/lib/customer-refund-constants";
import { buildCrossCompanyTransferApprovalReasonMap } from "@/lib/cross-company-transfer-approval-reason";
import { buildDispatchTodayPlannedReasonMap } from "@/lib/dispatch-today-approval-reason";
import { decimalToNumber } from "@/lib/inventory";
import { buildOpeningStockApprovalReasonMap } from "@/lib/opening-stock-approval-reason";
import { buildPiEditApprovalReasonMap } from "@/lib/pi-edit-approval-reason";
import { buildProductRateChangeApprovalReasonMap } from "@/lib/product-rate-change-approval-reason";
import { buildProjectMaterialReasonFromRemarks } from "@/lib/project-material-approval-reason";
import { listPendingAttendanceApprovals } from "@/lib/attendance-approvals";
import { calculateOutstanding } from "@/lib/proforma-invoices";
import { buildQuotationPriceApprovalReasonMap } from "@/lib/quotation-approval-reason";

export type ApprovalType =
  | "QUOTATION_PRICE"
  | "PI_BOOKING"
  | "DISPATCH_TODAY"
  | "DC_CANCEL"
  | "PI_CANCEL"
  | "PI_EDIT"
  | "PI_CREDIT"
  | "PI_CREDIT_ACCOUNTS"
  | "PROJECT_PROPOSAL"
  | "PROJECT_MATERIAL"
  | "OPENING_STOCK"
  | "PANEL_DAMAGE"
  | "CROSS_COMPANY_TRANSFER"
  | "INCOMING_LOT_EDIT"
  | "PRODUCT_RATE_CHANGE"
  | "CUSTOMER_REFUND"
  | "CUSTOMER_DELETE"
  | "ATTENDANCE_CORRECTION"
  | "ATTENDANCE_LEAVE";

export type PendingApprovalItem = {
  id: string;
  type: ApprovalType;
  moduleId: string;
  documentNo: string;
  subjectName: string;
  reason: string;
  requestedByName: string | null;
  requestedAt: string;
  href: string;
  canReject: boolean;
  /** Owning company of the record; sent back on decisions so "All companies" works. */
  companyId?: string;
};

export type ApprovalHistoryItem = {
  id: string;
  type: ApprovalType;
  moduleId: string;
  documentNo: string;
  subjectName: string;
  reason: string;
  decision: "APPROVED" | "REJECTED";
  requestedByName: string | null;
  decidedByName: string | null;
  requestedAt: string;
  decidedAt: string;
  href: string;
};

const TYPE_LABELS: Record<ApprovalType, string> = {
  QUOTATION_PRICE: "Quotation pricing",
  PI_BOOKING: "PI booking",
  DISPATCH_TODAY: "Dispatch today",
  DC_CANCEL: "DC cancel",
  PI_CANCEL: "PI cancel",
  PI_EDIT: "PI edit",
  PI_CREDIT: "PI credit (Sales Manager)",
  PI_CREDIT_ACCOUNTS: "PI credit (Accounts)",
  PROJECT_PROPOSAL: "Project proposal",
  PROJECT_MATERIAL: "Project material approval",
  OPENING_STOCK: "Opening stock",
  PANEL_DAMAGE: "Panel damage",
  CROSS_COMPANY_TRANSFER: "Cross-company transfer",
  INCOMING_LOT_EDIT: "Incoming lot edit",
  PRODUCT_RATE_CHANGE: "Product rate change",
  CUSTOMER_REFUND: "Customer refund",
  CUSTOMER_DELETE: "Customer delete",
  ATTENDANCE_CORRECTION: "Attendance correction",
  ATTENDANCE_LEAVE: "Leave request",
};

export function approvalTypeLabel(type: ApprovalType): string {
  return TYPE_LABELS[type];
}

function formatInr(amount: number): string {
  return `₹${amount.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
}

function remarksOrFallback(remarks: string | null | undefined, fallback: string): string {
  return remarks?.trim() || fallback;
}

function formatPiBookingFallbackReason(
  totalValue: number,
  warehouseName: string | null,
): string {
  const parts = [`Booking ${formatInr(totalValue)}`];
  if (warehouseName) parts.push(warehouseName);
  return parts.join(" · ");
}

async function resolveApprovalHistoryReason(
  prisma: PrismaClient,
  moduleType: ApprovalModuleType,
  approval: { remarks: string | null },
  info: { reason: string },
): Promise<string> {
  if (
    moduleType === ApprovalModuleType.QUOTATION ||
    moduleType === ApprovalModuleType.PI_EDIT ||
    moduleType === ApprovalModuleType.CROSS_COMPANY_TRANSFER
  ) {
    return info.reason;
  }
  if (moduleType === ApprovalModuleType.PROJECT_MATERIAL) {
    return buildProjectMaterialReasonFromRemarks(prisma, approval.remarks);
  }
  return remarksOrFallback(approval.remarks, info.reason);
}

function toIso(value: Date): string {
  return value.toISOString();
}

type PendingCountBucket = {
  type: ApprovalType;
  count: number;
  oldestAt: Date | null;
};

function emptyCount(type: ApprovalType): PendingCountBucket {
  return { type, count: 0, oldestAt: null };
}

async function countJoinedPendingApprovals(
  prisma: PrismaClient,
  type: ApprovalType,
  moduleType: ApprovalModuleType,
  matchModuleIds: (moduleIds: string[]) => Promise<Set<string>>,
): Promise<PendingCountBucket> {
  const approvals = await prisma.approvalRequest.findMany({
    where: {
      moduleType,
      status: ApprovalRequestStatus.PENDING,
    },
    select: { moduleId: true, createdAt: true },
  });
  if (approvals.length === 0) return emptyCount(type);

  const matched = await matchModuleIds(approvals.map((row) => row.moduleId));
  let count = 0;
  let oldestAt: Date | null = null;
  for (const approval of approvals) {
    if (!matched.has(approval.moduleId)) continue;
    count += 1;
    if (!oldestAt || approval.createdAt < oldestAt) oldestAt = approval.createdAt;
  }
  return { type, count, oldestAt };
}

async function countPendingQuotationApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingCountBucket> {
  return countJoinedPendingApprovals(
    prisma,
    "QUOTATION_PRICE",
    ApprovalModuleType.QUOTATION,
    async (moduleIds) => {
      const rows = await prisma.quotation.findMany({
        where: {
          companyId,
          id: { in: moduleIds },
          items: { some: { approvalStatus: ItemApprovalStatus.PENDING } },
        },
        select: { id: true },
      });
      return new Set(rows.map((row) => row.id));
    },
  );
}

async function countPendingBookingApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingCountBucket> {
  return countJoinedPendingApprovals(
    prisma,
    "PI_BOOKING",
    ApprovalModuleType.BOOKING,
    async (moduleIds) => {
      const rows = await prisma.proformaInvoice.findMany({
        where: {
          companyId,
          status: ProformaInvoiceStatus.PENDING_BOOKING,
          id: { in: moduleIds },
        },
        select: { id: true },
      });
      return new Set(rows.map((row) => row.id));
    },
  );
}

async function countPendingDispatchTodayApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingCountBucket> {
  return countJoinedPendingApprovals(
    prisma,
    "DISPATCH_TODAY",
    ApprovalModuleType.DISPATCH_TODAY,
    async (moduleIds) => {
      const rows = await prisma.proformaInvoice.findMany({
        where: { companyId, id: { in: moduleIds } },
        select: { id: true },
      });
      return new Set(rows.map((row) => row.id));
    },
  );
}

async function countPendingCrossCompanyTransferApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingCountBucket> {
  const approvals = await prisma.approvalRequest.findMany({
    where: {
      moduleType: ApprovalModuleType.CROSS_COMPANY_TRANSFER,
      status: ApprovalRequestStatus.PENDING,
    },
    select: { moduleId: true, createdAt: true },
  });
  if (approvals.length === 0) return emptyCount("CROSS_COMPANY_TRANSFER");

  const plans = await prisma.piCrossCompanyTransferPlan.findMany({
    where: {
      toCompanyId: companyId,
      id: { in: approvals.map((row) => row.moduleId) },
    },
    select: { id: true, piId: true },
  });
  if (plans.length === 0) return emptyCount("CROSS_COMPANY_TRANSFER");

  const piIds = [...new Set(plans.map((plan) => plan.piId))];
  const coveredByDispatchToday = new Set(
    (
      await prisma.approvalRequest.findMany({
        where: {
          moduleType: ApprovalModuleType.DISPATCH_TODAY,
          moduleId: { in: piIds },
          status: ApprovalRequestStatus.PENDING,
        },
        select: { moduleId: true },
      })
    ).map((row) => row.moduleId),
  );

  const visiblePlanIds = new Set(
    plans.filter((plan) => !coveredByDispatchToday.has(plan.piId)).map((plan) => plan.id),
  );

  let count = 0;
  let oldestAt: Date | null = null;
  for (const approval of approvals) {
    if (!visiblePlanIds.has(approval.moduleId)) continue;
    count += 1;
    if (!oldestAt || approval.createdAt < oldestAt) oldestAt = approval.createdAt;
  }
  return { type: "CROSS_COMPANY_TRANSFER", count, oldestAt };
}

async function countPendingDcCancelApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingCountBucket> {
  return countJoinedPendingApprovals(
    prisma,
    "DC_CANCEL",
    ApprovalModuleType.DC_CANCEL,
    async (moduleIds) => {
      const rows = await prisma.dispatch.findMany({
        where: {
          companyId,
          status: DispatchStatus.CANCEL_PENDING,
          id: { in: moduleIds },
        },
        select: { id: true },
      });
      return new Set(rows.map((row) => row.id));
    },
  );
}

async function countPendingPiCancelApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingCountBucket> {
  return countJoinedPendingApprovals(
    prisma,
    "PI_CANCEL",
    ApprovalModuleType.PI_CANCEL,
    async (moduleIds) => {
      const rows = await prisma.proformaInvoice.findMany({
        where: {
          companyId,
          status: ProformaInvoiceStatus.CANCEL_PENDING,
          id: { in: moduleIds },
        },
        select: { id: true },
      });
      return new Set(rows.map((row) => row.id));
    },
  );
}

async function countPendingPiEditApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingCountBucket> {
  const aggregate = await prisma.proformaInvoiceEditRequest.aggregate({
    where: { companyId, status: PiEditRequestStatus.PENDING },
    _count: { _all: true },
    _min: { createdAt: true },
  });
  return {
    type: "PI_EDIT",
    count: aggregate._count._all,
    oldestAt: aggregate._min.createdAt,
  };
}

async function countPendingPiCreditApprovals(
  prisma: PrismaClient,
  companyId: string,
  type: "PI_CREDIT" | "PI_CREDIT_ACCOUNTS",
  moduleType:
    | typeof ApprovalModuleType.PI_CREDIT
    | typeof ApprovalModuleType.PI_CREDIT_ACCOUNTS,
): Promise<PendingCountBucket> {
  return countJoinedPendingApprovals(prisma, type, moduleType, async (moduleIds) => {
    const rows = await prisma.proformaInvoice.findMany({
      where: { companyId, id: { in: moduleIds } },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  });
}

async function countPendingProposalApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingCountBucket> {
  const aggregate = await prisma.projectProposal.aggregate({
    where: { companyId, status: ProjectProposalStatus.PENDING_APPROVAL },
    _count: { _all: true },
    _min: { updatedAt: true },
  });
  return {
    type: "PROJECT_PROPOSAL",
    count: aggregate._count._all,
    oldestAt: aggregate._min.updatedAt,
  };
}

/**
 * Customer refunds are raised straight onto the refund row (no ApprovalRequest),
 * so the inbox counts refunds still PENDING_APPROVAL for the firm.
 */
async function countPendingCustomerRefundApprovals(
  prisma: PrismaClient,
  companyId: string,
  statuses: CustomerRefundStatus[],
): Promise<PendingCountBucket> {
  const rows = await prisma.customerRefund.findMany({
    where: { companyId, status: { in: statuses } },
    select: { submittedAt: true, requestedAt: true },
  });
  if (rows.length === 0) return emptyCount("CUSTOMER_REFUND");
  let oldestAt: Date | null = null;
  for (const row of rows) {
    const at = row.submittedAt ?? row.requestedAt;
    if (!oldestAt || at < oldestAt) oldestAt = at;
  }
  return { type: "CUSTOMER_REFUND", count: rows.length, oldestAt };
}

async function countPendingProjectMaterialApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingCountBucket> {
  return countJoinedPendingApprovals(
    prisma,
    "PROJECT_MATERIAL",
    ApprovalModuleType.PROJECT_MATERIAL,
    async (moduleIds) => {
      const rows = await prisma.project.findMany({
        where: { companyId, id: { in: moduleIds } },
        select: { id: true },
      });
      return new Set(rows.map((row) => row.id));
    },
  );
}

async function countPendingOpeningStockApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingCountBucket> {
  const aggregate = await prisma.inventoryOpeningAudit.aggregate({
    where: { companyId, status: OpeningAuditStatus.SUBMITTED },
    _count: { _all: true },
    _min: { submittedAt: true },
  });
  return {
    type: "OPENING_STOCK",
    count: aggregate._count._all,
    oldestAt: aggregate._min.submittedAt,
  };
}

async function countPendingPanelDamageApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingCountBucket> {
  const aggregate = await prisma.inventoryDamageReport.aggregate({
    where: { companyId, status: DamageReportStatus.PENDING },
    _count: { _all: true },
    _min: { createdAt: true },
  });
  return {
    type: "PANEL_DAMAGE",
    count: aggregate._count._all,
    oldestAt: aggregate._min.createdAt,
  };
}

async function countPendingIncomingLotEditApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingCountBucket> {
  const aggregate = await prisma.incomingLotChangeRequest.aggregate({
    where: { companyId, status: IncomingLotChangeStatus.PENDING },
    _count: { _all: true },
    _min: { createdAt: true },
  });
  return {
    type: "INCOMING_LOT_EDIT",
    count: aggregate._count._all,
    oldestAt: aggregate._min.createdAt,
  };
}

/** Role-gated pending counts without hydrating approval row payloads. */
export async function listPendingApprovalCounts(
  prisma: PrismaClient,
  companyId: string,
  userRoles: string[],
  types?: readonly ApprovalType[],
): Promise<Array<{ type: ApprovalType; count: number; oldestAt: string | null }>> {
  const allow = types ? new Set(types) : null;
  const include = (type: ApprovalType) => !allow || allow.has(type);
  const buckets: Promise<PendingCountBucket>[] = [];

  if (include("QUOTATION_PRICE") && canApproveQuotationPricing(userRoles)) {
    buckets.push(countPendingQuotationApprovals(prisma, companyId));
  }
  if (include("PI_BOOKING") && canApproveBooking(userRoles)) {
    buckets.push(countPendingBookingApprovals(prisma, companyId));
  }
  if (canApproveDispatchToday(userRoles)) {
    if (include("DISPATCH_TODAY")) {
      buckets.push(countPendingDispatchTodayApprovals(prisma, companyId));
    }
    if (include("CROSS_COMPANY_TRANSFER")) {
      buckets.push(countPendingCrossCompanyTransferApprovals(prisma, companyId));
    }
  }
  if (include("DC_CANCEL") && canApproveDispatchCancel(userRoles)) {
    buckets.push(countPendingDcCancelApprovals(prisma, companyId));
  }
  if (canApprovePiCancel(userRoles)) {
    if (include("PI_CANCEL")) {
      buckets.push(countPendingPiCancelApprovals(prisma, companyId));
    }
    if (include("PI_EDIT")) {
      buckets.push(countPendingPiEditApprovals(prisma, companyId));
    }
  }
  if (include("PI_CREDIT") && canApprovePiCreditSm(userRoles)) {
    buckets.push(
      countPendingPiCreditApprovals(
        prisma,
        companyId,
        "PI_CREDIT",
        ApprovalModuleType.PI_CREDIT,
      ),
    );
  }
  if (include("PI_CREDIT_ACCOUNTS") && canApprovePiCreditAccounts(userRoles)) {
    buckets.push(
      countPendingPiCreditApprovals(
        prisma,
        companyId,
        "PI_CREDIT_ACCOUNTS",
        ApprovalModuleType.PI_CREDIT_ACCOUNTS,
      ),
    );
  }
  if (include("CUSTOMER_REFUND") && canApproveRefund(userRoles)) {
    buckets.push(
      countPendingCustomerRefundApprovals(prisma, companyId, refundApprovalQueueStatuses(userRoles)),
    );
  }
  if (include("PROJECT_PROPOSAL") && canApproveProjectProposals(userRoles)) {
    buckets.push(countPendingProposalApprovals(prisma, companyId));
  }
  if (include("PROJECT_MATERIAL") && canEditProjectMaterial(userRoles)) {
    buckets.push(countPendingProjectMaterialApprovals(prisma, companyId));
  }
  if (include("OPENING_STOCK") && canApproveOpeningStock(userRoles)) {
    buckets.push(countPendingOpeningStockApprovals(prisma, companyId));
  }
  if (include("PANEL_DAMAGE") && canApprovePanelDamage(userRoles)) {
    buckets.push(countPendingPanelDamageApprovals(prisma, companyId));
  }
  if (include("INCOMING_LOT_EDIT") && canApproveIncomingLotEdit(userRoles)) {
    buckets.push(countPendingIncomingLotEditApprovals(prisma, companyId));
  }

  const rows = await Promise.all(buckets);
  return rows.map((row) => ({
    type: row.type,
    count: row.count,
    oldestAt: row.oldestAt ? toIso(row.oldestAt) : null,
  }));
}

function resolveCompanyIds(companyIds: string | string[]): string[] {
  return Array.isArray(companyIds) ? companyIds : [companyIds];
}

export async function countPendingApprovalsForUser(
  prisma: PrismaClient,
  companyIds: string | string[],
  userRoles: string[],
  userId?: string,
): Promise<number> {
  const ids = resolveCompanyIds(companyIds);
  const [companyBuckets, rateChangeBucket, customerDeleteCount] = await Promise.all([
    Promise.all(ids.map((companyId) => listPendingApprovalCounts(prisma, companyId, userRoles))),
    canApproveProductRateChange(userRoles) && userId
      ? countPendingProductRateChangeApprovals(prisma, userId)
      : Promise.resolve(emptyCount("PRODUCT_RATE_CHANGE")),
    // Customers are global, so deletion requests are counted once, not per company.
    canApproveCustomerDeletion(userRoles)
      ? prisma.customerDeletionRequest.count({ where: { status: "PENDING" } })
      : Promise.resolve(0),
  ]);
  return (
    [...companyBuckets.flat(), rateChangeBucket].reduce((sum, row) => sum + row.count, 0) +
    customerDeleteCount
  );
}

async function listPendingApprovalsForCompany(
  prisma: PrismaClient,
  companyId: string,
  userRoles: string[],
): Promise<PendingApprovalItem[]> {
  const buckets: Promise<PendingApprovalItem[]>[] = [];

  if (canApproveQuotationPricing(userRoles)) {
    buckets.push(listPendingQuotationApprovals(prisma, companyId));
  }
  if (canApproveBooking(userRoles)) {
    buckets.push(listPendingBookingApprovals(prisma, companyId));
  }
  if (canApproveDispatchToday(userRoles)) {
    buckets.push(listPendingDispatchTodayApprovals(prisma, companyId));
    buckets.push(listPendingCrossCompanyTransferApprovals(prisma, companyId));
  }
  if (canApproveDispatchCancel(userRoles)) {
    buckets.push(listPendingDcCancelApprovals(prisma, companyId));
  }
  if (canApprovePiCancel(userRoles)) {
    buckets.push(listPendingPiCancelApprovals(prisma, companyId));
    buckets.push(listPendingPiEditApprovals(prisma, companyId));
  }
  if (canApprovePiCreditSm(userRoles)) {
    buckets.push(listPendingPiCreditSmApprovals(prisma, companyId));
  }
  if (canApprovePiCreditAccounts(userRoles)) {
    buckets.push(listPendingPiCreditAccountsApprovals(prisma, companyId));
  }
  if (canApproveRefund(userRoles)) {
    buckets.push(
      listPendingCustomerRefundApprovals(prisma, companyId, refundApprovalQueueStatuses(userRoles)),
    );
  }
  if (canApproveProjectProposals(userRoles)) {
    buckets.push(listPendingProposalApprovals(prisma, companyId));
  }
  if (canEditProjectMaterial(userRoles)) {
    buckets.push(listPendingProjectMaterialApprovals(prisma, companyId));
  }
  if (canApproveOpeningStock(userRoles)) {
    buckets.push(listPendingOpeningStockApprovals(prisma, companyId));
  }
  if (canApprovePanelDamage(userRoles)) {
    buckets.push(listPendingPanelDamageApprovals(prisma, companyId));
  }
  if (canApproveIncomingLotEdit(userRoles)) {
    buckets.push(listPendingIncomingLotEditApprovals(prisma, companyId));
  }

  const groups = await Promise.all(buckets);
  return groups.flat().sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
}

export async function listPendingApprovals(
  prisma: PrismaClient,
  companyIds: string | string[],
  userRoles: string[],
  userId?: string,
): Promise<PendingApprovalItem[]> {
  const ids = resolveCompanyIds(companyIds);
  const groups = await Promise.all(
    ids.map(async (companyId) =>
      (await listPendingApprovalsForCompany(prisma, companyId, userRoles)).map((item) => ({
        ...item,
        companyId,
      })),
    ),
  );
  let items: PendingApprovalItem[] = groups.flat();
  if (userId) {
    // Attendance requests are company-independent; the helper scopes them to what this user may decide.
    items = [...items, ...(await listPendingAttendanceApprovals(prisma, userId, userRoles))];
  }
  if (canApproveProductRateChange(userRoles) && userId) {
    items = [...items, ...(await listPendingProductRateChangeApprovals(prisma, userId))];
  }
  if (canApproveCustomerDeletion(userRoles)) {
    items = [...items, ...(await listPendingCustomerDeleteApprovals(prisma))];
  }
  return items.sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
}

async function listApprovalHistoryForCompany(
  prisma: PrismaClient,
  companyId: string,
  userRoles: string[],
  limit: number,
): Promise<ApprovalHistoryItem[]> {
  const buckets: Promise<ApprovalHistoryItem[]>[] = [];

  if (canApproveQuotationPricing(userRoles)) {
    buckets.push(listQuotationApprovalHistory(prisma, companyId));
  }
  if (canApproveBooking(userRoles)) {
    buckets.push(listBookingApprovalHistory(prisma, companyId));
  }
  if (canApproveDispatchToday(userRoles)) {
    buckets.push(listDispatchTodayApprovalHistory(prisma, companyId));
    buckets.push(listCrossCompanyTransferApprovalHistory(prisma, companyId));
  }
  if (canApproveDispatchCancel(userRoles)) {
    buckets.push(listDcCancelApprovalHistory(prisma, companyId));
  }
  if (canApprovePiCancel(userRoles)) {
    buckets.push(listPiCancelApprovalHistory(prisma, companyId));
    buckets.push(listPiEditApprovalHistory(prisma, companyId));
  }
  if (canApprovePiCreditSm(userRoles) || canApprovePiCreditAccounts(userRoles)) {
    buckets.push(listPiCreditApprovalHistory(prisma, companyId));
  }
  if (canApproveProjectProposals(userRoles)) {
    buckets.push(listProposalApprovalHistory(prisma, companyId));
  }
  if (canEditProjectMaterial(userRoles)) {
    buckets.push(listProjectMaterialApprovalHistory(prisma, companyId));
  }
  if (canApproveOpeningStock(userRoles)) {
    buckets.push(listOpeningStockApprovalHistory(prisma, companyId));
  }
  if (canApprovePanelDamage(userRoles)) {
    buckets.push(listPanelDamageApprovalHistory(prisma, companyId));
  }
  if (canApproveIncomingLotEdit(userRoles)) {
    buckets.push(listIncomingLotEditApprovalHistory(prisma, companyId));
  }

  const groups = await Promise.all(buckets);
  return groups
    .flat()
    .sort((a, b) => b.decidedAt.localeCompare(a.decidedAt))
    .slice(0, limit);
}

export async function listApprovalHistory(
  prisma: PrismaClient,
  companyIds: string | string[],
  userRoles: string[],
  limit = 100,
): Promise<ApprovalHistoryItem[]> {
  const ids = resolveCompanyIds(companyIds);
  const groups = await Promise.all(
    ids.map((companyId) =>
      listApprovalHistoryForCompany(prisma, companyId, userRoles, limit),
    ),
  );
  let items = groups.flat();
  if (canApproveProductRateChange(userRoles)) {
    items = [...items, ...(await listProductRateChangeApprovalHistory(prisma))];
  }
  if (canApproveCustomerDeletion(userRoles)) {
    items = [...items, ...(await listCustomerDeleteApprovalHistory(prisma))];
  }
  return items
    .sort((a, b) => b.decidedAt.localeCompare(a.decidedAt))
    .slice(0, limit);
}

async function listPendingQuotationApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingApprovalItem[]> {
  const approvals = await prisma.approvalRequest.findMany({
    where: {
      moduleType: ApprovalModuleType.QUOTATION,
      status: ApprovalRequestStatus.PENDING,
    },
    include: { requestedBy: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
  });
  if (approvals.length === 0) return [];

  const rows = await prisma.quotation.findMany({
    where: {
      companyId,
      id: { in: approvals.map((row) => row.moduleId) },
      items: { some: { approvalStatus: ItemApprovalStatus.PENDING } },
    },
    include: {
      customer: { select: { customerName: true } },
    },
  });
  const quotationMap = new Map(rows.map((row) => [row.id, row]));
  const reasonMap = await buildQuotationPriceApprovalReasonMap(
    prisma,
    rows.map((row) => row.id),
    "pending",
  );

  return approvals.flatMap((approval) => {
    const row = quotationMap.get(approval.moduleId);
    if (!row) return [];
    return [
      {
        id: `QUOTATION_PRICE:${row.id}`,
        type: "QUOTATION_PRICE" as const,
        moduleId: row.id,
        documentNo: row.quotationNo,
        subjectName: row.customer.customerName,
        reason: reasonMap.get(row.id) ?? "Below-minimum pricing",
        requestedByName: approval.requestedBy.name,
        requestedAt: toIso(approval.createdAt),
        href: `/sales/quotations/${row.id}`,
        canReject: true,
      },
    ];
  });
}

async function listPendingBookingApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingApprovalItem[]> {
  const approvals = await prisma.approvalRequest.findMany({
    where: {
      moduleType: ApprovalModuleType.BOOKING,
      status: ApprovalRequestStatus.PENDING,
    },
    include: { requestedBy: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
  });
  if (approvals.length === 0) return [];

  const rows = await prisma.proformaInvoice.findMany({
    where: {
      companyId,
      status: ProformaInvoiceStatus.PENDING_BOOKING,
      id: { in: approvals.map((row) => row.moduleId) },
    },
    include: {
      customer: { select: { customerName: true } },
      salesUser: { select: { name: true } },
      warehouse: { select: { name: true } },
    },
  });
  const piMap = new Map(rows.map((row) => [row.id, row]));

  return approvals.flatMap((approval) => {
    const row = piMap.get(approval.moduleId);
    if (!row) return [];
    return [
      {
        id: `PI_BOOKING:${row.id}`,
        type: "PI_BOOKING" as const,
        moduleId: row.id,
        documentNo: row.piNo,
        subjectName: row.customer.customerName,
        reason: remarksOrFallback(
          approval.remarks,
          formatPiBookingFallbackReason(
            decimalToNumber(row.totalValue),
            row.warehouse?.name ?? null,
          ),
        ),
        requestedByName: approval.requestedBy.name,
        requestedAt: toIso(approval.createdAt),
        href: `/sales/proforma-invoices/${row.id}`,
        canReject: true,
      },
    ];
  });
}

async function listPendingDispatchTodayApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingApprovalItem[]> {
  const approvals = await prisma.approvalRequest.findMany({
    where: {
      moduleType: ApprovalModuleType.DISPATCH_TODAY,
      status: ApprovalRequestStatus.PENDING,
    },
    include: { requestedBy: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
  });
  if (approvals.length === 0) return [];

  const pis = await prisma.proformaInvoice.findMany({
    where: {
      companyId,
      id: { in: approvals.map((row) => row.moduleId) },
    },
    include: {
      customer: { select: { customerName: true } },
      salesUser: { select: { name: true } },
    },
  });
  const piMap = new Map(pis.map((pi) => [pi.id, pi]));
  const plannedReasonMap = await buildDispatchTodayPlannedReasonMap(
    prisma,
    pis.map((pi) => pi.id),
  );

  return approvals.flatMap((approval) => {
    const pi = piMap.get(approval.moduleId);
    if (!pi) return [];
    return [
      {
        id: `DISPATCH_TODAY:${pi.id}`,
        type: "DISPATCH_TODAY" as const,
        moduleId: pi.id,
        documentNo: pi.piNo,
        subjectName: pi.customer.customerName,
        reason: remarksOrFallback(
          approval.remarks,
          plannedReasonMap.get(pi.id) ?? "Dispatch today approval requested",
        ),
        requestedByName: approval.requestedBy.name,
        requestedAt: toIso(approval.createdAt),
        href: `/sales/proforma-invoices/${pi.id}`,
        canReject: true,
      },
    ];
  });
}

async function listPendingCrossCompanyTransferApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingApprovalItem[]> {
  const approvals = await prisma.approvalRequest.findMany({
    where: {
      moduleType: ApprovalModuleType.CROSS_COMPANY_TRANSFER,
      status: ApprovalRequestStatus.PENDING,
    },
    include: { requestedBy: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
  });
  if (approvals.length === 0) return [];

  const plans = await prisma.piCrossCompanyTransferPlan.findMany({
    where: {
      toCompanyId: companyId,
      id: { in: approvals.map((row) => row.moduleId) },
    },
    include: {
      pi: {
        include: {
          customer: { select: { customerName: true } },
        },
      },
      fromCompany: { select: { code: true } },
    },
  });
  const planMap = new Map(plans.map((plan) => [plan.id, plan]));
  const transferReasonMap = await buildCrossCompanyTransferApprovalReasonMap(
    prisma,
    plans.map((plan) => plan.id),
  );

  // Hide standalone transfer rows when a DISPATCH_TODAY approval already
  // covers the same PI (single combined message path).
  const piIds = [...new Set(plans.map((plan) => plan.piId))];
  const coveredByDispatchToday =
    piIds.length === 0
      ? new Set<string>()
      : new Set(
          (
            await prisma.approvalRequest.findMany({
              where: {
                moduleType: ApprovalModuleType.DISPATCH_TODAY,
                moduleId: { in: piIds },
                status: ApprovalRequestStatus.PENDING,
              },
              select: { moduleId: true },
            })
          ).map((row) => row.moduleId),
        );

  return approvals.flatMap((approval) => {
    const plan = planMap.get(approval.moduleId);
    if (!plan) return [];
    if (coveredByDispatchToday.has(plan.piId)) return [];
    return [
      {
        id: `CROSS_COMPANY_TRANSFER:${plan.id}`,
        type: "CROSS_COMPANY_TRANSFER" as const,
        moduleId: plan.id,
        documentNo: plan.pi.piNo,
        subjectName: plan.pi.customer.customerName,
        reason: remarksOrFallback(
          approval.remarks,
          transferReasonMap.get(plan.id) ??
            `Transfer shortfall stock from ${plan.fromCompany.code}`,
        ),
        requestedByName: approval.requestedBy.name,
        requestedAt: toIso(approval.createdAt),
        href: `/sales/proforma-invoices/${plan.piId}`,
        canReject: true,
      },
    ];
  });
}

async function listPendingDcCancelApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingApprovalItem[]> {
  const approvals = await prisma.approvalRequest.findMany({
    where: {
      moduleType: ApprovalModuleType.DC_CANCEL,
      status: ApprovalRequestStatus.PENDING,
    },
    include: { requestedBy: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
  });
  if (approvals.length === 0) return [];

  const rows = await prisma.dispatch.findMany({
    where: {
      companyId,
      status: DispatchStatus.CANCEL_PENDING,
      id: { in: approvals.map((row) => row.moduleId) },
    },
    include: {
      customer: { select: { customerName: true } },
      createdBy: { select: { name: true } },
    },
  });
  const dispatchMap = new Map(rows.map((row) => [row.id, row]));

  return approvals.flatMap((approval) => {
    const row = dispatchMap.get(approval.moduleId);
    if (!row) return [];
    return [
      {
        id: `DC_CANCEL:${row.id}`,
        type: "DC_CANCEL" as const,
        moduleId: row.id,
        documentNo: row.dcNo,
        subjectName: row.customer.customerName,
        reason: remarksOrFallback(
          approval.remarks,
          "Delivery challan cancellation requested",
        ),
        requestedByName: approval.requestedBy.name,
        requestedAt: toIso(approval.createdAt),
        href: `/inventory/dispatches/${row.id}`,
        canReject: true,
      },
    ];
  });
}

async function listPendingPiCancelApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingApprovalItem[]> {
  const approvals = await prisma.approvalRequest.findMany({
    where: {
      moduleType: ApprovalModuleType.PI_CANCEL,
      status: ApprovalRequestStatus.PENDING,
    },
    include: { requestedBy: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
  });
  if (approvals.length === 0) return [];

  const rows = await prisma.proformaInvoice.findMany({
    where: {
      companyId,
      status: ProformaInvoiceStatus.CANCEL_PENDING,
      id: { in: approvals.map((row) => row.moduleId) },
    },
    include: {
      customer: { select: { customerName: true } },
      salesUser: { select: { name: true } },
    },
  });
  const piMap = new Map(rows.map((row) => [row.id, row]));

  return approvals.flatMap((approval) => {
    const row = piMap.get(approval.moduleId);
    if (!row) return [];
    return [
      {
        id: `PI_CANCEL:${row.id}`,
        type: "PI_CANCEL" as const,
        moduleId: row.id,
        documentNo: row.piNo,
        subjectName: row.customer.customerName,
        reason: remarksOrFallback(
          approval.remarks,
          "Proforma invoice cancellation requested",
        ),
        requestedByName: approval.requestedBy.name,
        requestedAt: toIso(approval.createdAt),
        href: `/sales/proforma-invoices/${row.id}`,
        canReject: true,
      },
    ];
  });
}

async function listPendingPiEditApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingApprovalItem[]> {
  const rows = await prisma.proformaInvoiceEditRequest.findMany({
    where: { companyId, status: PiEditRequestStatus.PENDING },
    include: {
      proformaInvoice: { select: { piNo: true } },
      proposedCustomer: { select: { customerName: true } },
      requestedBy: { select: { name: true } },
    },
    orderBy: { createdAt: "desc" },
  });
  const reasonMap = await buildPiEditApprovalReasonMap(
    prisma,
    rows.map((row) => row.id),
  );

  return rows.map((row) => ({
    id: `PI_EDIT:${row.id}`,
    type: "PI_EDIT" as const,
    moduleId: row.id,
    documentNo: row.proformaInvoice.piNo,
    subjectName: row.proposedCustomer.customerName,
    reason: reasonMap.get(row.id) ?? "Proforma invoice edit",
    requestedByName: row.requestedBy.name,
    requestedAt: toIso(row.createdAt),
    href: `/sales/proforma-invoices/${row.piId}`,
    canReject: true,
  }));
}

async function listPendingPiCreditSmApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingApprovalItem[]> {
  return listPendingPiCreditApprovals(prisma, companyId, {
    moduleType: ApprovalModuleType.PI_CREDIT,
    type: "PI_CREDIT",
    reasonFallback: "Credit dispatch — Sales Manager approval",
  });
}

async function listPendingPiCreditAccountsApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingApprovalItem[]> {
  return listPendingPiCreditApprovals(prisma, companyId, {
    moduleType: ApprovalModuleType.PI_CREDIT_ACCOUNTS,
    type: "PI_CREDIT_ACCOUNTS",
    reasonFallback: "Credit dispatch — Accounts approval",
  });
}

async function listPendingPiCreditApprovals(
  prisma: PrismaClient,
  companyId: string,
  options: {
    moduleType: typeof ApprovalModuleType.PI_CREDIT | typeof ApprovalModuleType.PI_CREDIT_ACCOUNTS;
    type: "PI_CREDIT" | "PI_CREDIT_ACCOUNTS";
    reasonFallback: string;
  },
): Promise<PendingApprovalItem[]> {
  const approvals = await prisma.approvalRequest.findMany({
    where: {
      moduleType: options.moduleType,
      status: ApprovalRequestStatus.PENDING,
    },
    include: { requestedBy: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
  });
  if (approvals.length === 0) return [];

  const rows = await prisma.proformaInvoice.findMany({
    where: {
      companyId,
      id: { in: approvals.map((row) => row.moduleId) },
      creditStatus:
        options.moduleType === ApprovalModuleType.PI_CREDIT
          ? PiCreditStatus.PENDING_SM
          : PiCreditStatus.PENDING_ACCOUNTS,
    },
    include: {
      customer: { select: { customerName: true } },
      salesUser: { select: { name: true } },
      payments: { select: { amount: true } },
    },
  });
  const piMap = new Map(rows.map((row) => [row.id, row]));

  return approvals.flatMap((approval) => {
    const row = piMap.get(approval.moduleId);
    if (!row) return [];
    const totalValue = decimalToNumber(row.totalValue);
    const totalPaid = row.payments.reduce(
      (sum, payment) => sum + decimalToNumber(payment.amount),
      0,
    );
    const outstanding = calculateOutstanding(totalValue, totalPaid);
    const creditFallback = `${options.reasonFallback} · Outstanding ${formatInr(outstanding)} of ${formatInr(totalValue)}`;
    return [
      {
        id: `${options.type}:${row.id}`,
        type: options.type,
        moduleId: row.id,
        documentNo: row.piNo,
        subjectName: row.customer.customerName,
        reason: remarksOrFallback(approval.remarks, creditFallback),
        requestedByName: approval.requestedBy.name,
        requestedAt: toIso(approval.createdAt),
        href: `/sales/proforma-invoices/${row.id}`,
        canReject: true,
      },
    ];
  });
}

async function listPendingProposalApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingApprovalItem[]> {
  const rows = await prisma.projectProposal.findMany({
    where: { companyId, status: ProjectProposalStatus.PENDING_APPROVAL },
    include: {
      salesUser: { select: { name: true } },
      revisions: {
        select: {
          revisionNo: true,
          customerName: true,
          discountAmount: true,
        },
      },
      approvals: {
        where: { status: ProjectProposalApprovalStatus.PENDING },
        include: { requestedBy: { select: { name: true } } },
        orderBy: { createdAt: "desc" },
        take: 1,
      },
    },
    orderBy: { updatedAt: "desc" },
  });

  return rows.map((row) => {
    const revision =
      row.revisions.find((entry) => entry.revisionNo === row.currentRevisionNo) ??
      row.revisions[row.revisions.length - 1];
    const pending = row.approvals[0];
    const discount = Number(revision?.discountAmount ?? pending?.discountAmount ?? 0);
    const postConversion = Boolean(row.convertedAt);
    return {
      id: `PROJECT_PROPOSAL:${row.id}`,
      type: "PROJECT_PROPOSAL" as const,
      moduleId: row.id,
      documentNo: row.proposalNo,
      subjectName: revision?.customerName ?? "—",
      reason: postConversion
        ? `Post-conversion requirement change (discount ${formatInr(discount)})`
        : `Discount ${formatInr(discount)} requires approval`,
      requestedByName: pending?.requestedBy.name ?? row.salesUser.name,
      requestedAt: toIso(pending?.createdAt ?? row.updatedAt),
      href: `/projects/proposals/${row.id}`,
      canReject: true,
    };
  });
}

async function listPendingCustomerRefundApprovals(
  prisma: PrismaClient,
  companyId: string,
  statuses: CustomerRefundStatus[],
): Promise<PendingApprovalItem[]> {
  const refunds = await prisma.customerRefund.findMany({
    where: { companyId, status: { in: statuses } },
    include: {
      customer: { select: { customerName: true } },
      requestedBy: { select: { name: true } },
    },
    orderBy: { submittedAt: "desc" },
  });

  return refunds.map((refund) => ({
    id: `CUSTOMER_REFUND:${refund.id}`,
    type: "CUSTOMER_REFUND" as const,
    moduleId: refund.id,
    documentNo: refund.refundNumber,
    subjectName: refund.customer.customerName,
    reason: `${CUSTOMER_REFUND_REASON_LABELS[refund.reason]} · ${formatInr(
      decimalToNumber(refund.requestedAmount),
    )}`,
    requestedByName: refund.requestedBy.name,
    requestedAt: toIso(refund.submittedAt ?? refund.requestedAt),
    href: `/accounts/refunds/${refund.id}`,
    canReject: true,
    companyId,
  }));
}

async function listPendingProjectMaterialApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingApprovalItem[]> {
  const approvals = await prisma.approvalRequest.findMany({
    where: {
      moduleType: ApprovalModuleType.PROJECT_MATERIAL,
      status: ApprovalRequestStatus.PENDING,
    },
    include: { requestedBy: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
  });

  if (approvals.length === 0) return [];

  const projectIds = approvals.map((row) => row.moduleId);
  const projects = await prisma.project.findMany({
    where: { companyId, id: { in: projectIds } },
    include: { proposal: { select: { proposalNo: true } } },
  });
  const projectMap = new Map(projects.map((row) => [row.id, row]));

  const reasonEntries = await Promise.all(
    approvals.map(async (approval) => [
      approval.id,
      await buildProjectMaterialReasonFromRemarks(prisma, approval.remarks),
    ] as const),
  );
  const reasonMap = new Map(reasonEntries);

  return approvals.flatMap((approval) => {
    const project = projectMap.get(approval.moduleId);
    if (!project) return [];

    return [
      {
        id: `PROJECT_MATERIAL:${approval.id}`,
        type: "PROJECT_MATERIAL" as const,
        moduleId: project.id,
        documentNo: project.projectNo,
        subjectName: `${project.customerName} · ${project.proposal?.proposalNo ?? "-"}`,
        reason: reasonMap.get(approval.id) ?? "Project material assignment",
        requestedByName: approval.requestedBy.name,
        requestedAt: toIso(approval.createdAt),
        href: `/projects/execution/${project.id}`,
        canReject: true,
      },
    ];
  });
}

async function listPendingOpeningStockApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingApprovalItem[]> {
  const rows = await prisma.inventoryOpeningAudit.findMany({
    where: { companyId, status: OpeningAuditStatus.SUBMITTED },
    include: {
      warehouse: { select: { name: true } },
      submittedBy: { select: { name: true } },
      createdBy: { select: { name: true } },
    },
    orderBy: { submittedAt: "desc" },
  });
  const reasonMap = await buildOpeningStockApprovalReasonMap(
    prisma,
    rows.map((row) => row.id),
  );

  return rows.map((row) => ({
    id: `OPENING_STOCK:${row.id}`,
    type: "OPENING_STOCK" as const,
    moduleId: row.id,
    documentNo: row.auditNumber,
    subjectName: row.warehouse.name,
    reason: reasonMap.get(row.id) ?? "Opening stock audit submitted for approval",
    requestedByName: row.submittedBy?.name ?? row.createdBy.name,
    requestedAt: toIso(row.submittedAt ?? row.updatedAt),
    href: `/inventory/audits/opening/${row.id}`,
    canReject: true,
  }));
}

async function listPendingPanelDamageApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingApprovalItem[]> {
  const rows = await prisma.inventoryDamageReport.findMany({
    where: { companyId, status: DamageReportStatus.PENDING },
    include: {
      product: { select: { displayName: true } },
      warehouse: { select: { name: true } },
      requestedBy: { select: { name: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  return rows.map((row) => ({
    id: `PANEL_DAMAGE:${row.id}`,
    type: "PANEL_DAMAGE" as const,
    moduleId: row.id,
    documentNo: row.serialNumber,
    subjectName: `${row.product.displayName} · ${row.warehouse.name}`,
    reason: `${DAMAGE_CATEGORY_LABELS[row.category]}: ${row.reason}`,
    requestedByName: row.requestedBy.name,
    requestedAt: toIso(row.createdAt),
    href: `/inventory/damaged?highlight=${row.id}`,
    canReject: true,
  }));
}

async function listPendingIncomingLotEditApprovals(
  prisma: PrismaClient,
  companyId: string,
): Promise<PendingApprovalItem[]> {
  const rows = await prisma.incomingLotChangeRequest.findMany({
    where: { companyId, status: IncomingLotChangeStatus.PENDING },
    include: {
      lot: { select: { lotNumber: true, warehouse: { select: { name: true } } } },
      previousProduct: { select: { displayName: true } },
      proposedProduct: { select: { displayName: true } },
      requestedBy: { select: { name: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  return rows.map((row) => {
    const parts: string[] = [];
    if (row.previousProductId !== row.proposedProductId) {
      parts.push(
        `Product: ${row.previousProduct.displayName} → ${row.proposedProduct.displayName}`,
      );
    }
    if (Number(row.previousQuantity) !== Number(row.proposedQuantity)) {
      parts.push(`Qty: ${Number(row.previousQuantity)} → ${Number(row.proposedQuantity)}`);
    }
    if (row.previousPurchaseInvoiceNo !== row.proposedPurchaseInvoiceNo) {
      parts.push(
        `Invoice: ${row.previousPurchaseInvoiceNo} → ${row.proposedPurchaseInvoiceNo}`,
      );
    }

    return {
      id: `INCOMING_LOT_EDIT:${row.id}`,
      type: "INCOMING_LOT_EDIT" as const,
      moduleId: row.id,
      documentNo: row.lot.lotNumber,
      subjectName: `${row.proposedProduct.displayName} · ${row.lot.warehouse.name}`,
      reason: parts.join(" · ") || "Receive-time lot edit",
      requestedByName: row.requestedBy.name,
      requestedAt: toIso(row.createdAt),
      href: `/inventory/incoming/${row.lotId}`,
      canReject: true,
    };
  });
}

async function listQuotationApprovalHistory(
  prisma: PrismaClient,
  companyId: string,
): Promise<ApprovalHistoryItem[]> {
  return listApprovalRequestHistory(prisma, companyId, ApprovalModuleType.QUOTATION, "QUOTATION_PRICE");
}

async function listBookingApprovalHistory(
  prisma: PrismaClient,
  companyId: string,
): Promise<ApprovalHistoryItem[]> {
  return listApprovalRequestHistory(prisma, companyId, ApprovalModuleType.BOOKING, "PI_BOOKING");
}

async function listDispatchTodayApprovalHistory(
  prisma: PrismaClient,
  companyId: string,
): Promise<ApprovalHistoryItem[]> {
  return listApprovalRequestHistory(
    prisma,
    companyId,
    ApprovalModuleType.DISPATCH_TODAY,
    "DISPATCH_TODAY",
  );
}

async function listCrossCompanyTransferApprovalHistory(
  prisma: PrismaClient,
  companyId: string,
): Promise<ApprovalHistoryItem[]> {
  return listApprovalRequestHistory(
    prisma,
    companyId,
    ApprovalModuleType.CROSS_COMPANY_TRANSFER,
    "CROSS_COMPANY_TRANSFER",
  );
}

async function listDcCancelApprovalHistory(
  prisma: PrismaClient,
  companyId: string,
): Promise<ApprovalHistoryItem[]> {
  return listApprovalRequestHistory(prisma, companyId, ApprovalModuleType.DC_CANCEL, "DC_CANCEL");
}

async function listPiCancelApprovalHistory(
  prisma: PrismaClient,
  companyId: string,
): Promise<ApprovalHistoryItem[]> {
  return listApprovalRequestHistory(prisma, companyId, ApprovalModuleType.PI_CANCEL, "PI_CANCEL");
}

async function listPiEditApprovalHistory(
  prisma: PrismaClient,
  companyId: string,
): Promise<ApprovalHistoryItem[]> {
  return listApprovalRequestHistory(prisma, companyId, ApprovalModuleType.PI_EDIT, "PI_EDIT");
}

async function listPiCreditApprovalHistory(
  prisma: PrismaClient,
  companyId: string,
): Promise<ApprovalHistoryItem[]> {
  const [sm, accounts] = await Promise.all([
    listApprovalRequestHistory(prisma, companyId, ApprovalModuleType.PI_CREDIT, "PI_CREDIT"),
    listApprovalRequestHistory(
      prisma,
      companyId,
      ApprovalModuleType.PI_CREDIT_ACCOUNTS,
      "PI_CREDIT_ACCOUNTS",
    ),
  ]);
  return [...sm, ...accounts];
}

async function listApprovalRequestHistory(
  prisma: PrismaClient,
  companyId: string,
  moduleType: ApprovalModuleType,
  type: ApprovalType,
): Promise<ApprovalHistoryItem[]> {
  const approvals = await prisma.approvalRequest.findMany({
    where: {
      moduleType,
      status: { in: [ApprovalRequestStatus.APPROVED, ApprovalRequestStatus.REJECTED] },
    },
    include: {
      requestedBy: { select: { name: true } },
      approvedBy: { select: { name: true } },
    },
    orderBy: { updatedAt: "desc" },
    take: 80,
  });
  if (approvals.length === 0) return [];

  const moduleIds = approvals.map((row) => row.moduleId);
  const meta = await loadModuleMeta(prisma, companyId, moduleType, moduleIds);

  const items = await Promise.all(
    approvals.map(async (approval) => {
      const info = meta.get(approval.moduleId);
      if (!info) return null;
      return {
        id: `${type}:${approval.id}`,
        type,
        moduleId: approval.moduleId,
        documentNo: info.documentNo,
        subjectName: info.subjectName,
        reason: await resolveApprovalHistoryReason(prisma, moduleType, approval, info),
        decision:
          approval.status === ApprovalRequestStatus.APPROVED ? ("APPROVED" as const) : ("REJECTED" as const),
        requestedByName: approval.requestedBy.name,
        decidedByName: approval.approvedBy?.name ?? null,
        requestedAt: toIso(approval.createdAt),
        decidedAt: toIso(approval.updatedAt),
        href: info.href,
      };
    }),
  );

  return items.flatMap((item) => (item ? [item] : []));
}

async function listProposalApprovalHistory(
  prisma: PrismaClient,
  companyId: string,
): Promise<ApprovalHistoryItem[]> {
  const rows = await prisma.projectProposalApproval.findMany({
    where: {
      status: {
        in: [ProjectProposalApprovalStatus.APPROVED, ProjectProposalApprovalStatus.REJECTED],
      },
      proposal: { companyId },
    },
    include: {
      requestedBy: { select: { name: true } },
      decidedBy: { select: { name: true } },
      proposal: { select: { id: true, proposalNo: true, convertedAt: true } },
      revision: { select: { customerName: true, discountAmount: true } },
    },
    orderBy: { updatedAt: "desc" },
    take: 80,
  });

  return rows.map((row) => ({
    id: `PROJECT_PROPOSAL:${row.id}`,
    type: "PROJECT_PROPOSAL" as const,
    moduleId: row.proposal.id,
    documentNo: row.proposal.proposalNo,
    subjectName: row.revision.customerName,
    reason: row.proposal.convertedAt
      ? `Post-conversion change (${formatInr(Number(row.discountAmount))})`
      : `Discount ${formatInr(Number(row.discountAmount))}`,
    decision: row.status === ProjectProposalApprovalStatus.APPROVED ? "APPROVED" : "REJECTED",
    requestedByName: row.requestedBy.name,
    decidedByName: row.decidedBy?.name ?? null,
    requestedAt: toIso(row.createdAt),
    decidedAt: toIso(row.updatedAt),
    href: `/projects/proposals/${row.proposal.id}`,
  }));
}

async function listProjectMaterialApprovalHistory(
  prisma: PrismaClient,
  companyId: string,
): Promise<ApprovalHistoryItem[]> {
  return listApprovalRequestHistory(
    prisma,
    companyId,
    ApprovalModuleType.PROJECT_MATERIAL,
    "PROJECT_MATERIAL",
  );
}

async function listOpeningStockApprovalHistory(
  prisma: PrismaClient,
  companyId: string,
): Promise<ApprovalHistoryItem[]> {
  const [approved, rejectLogs] = await Promise.all([
    prisma.inventoryOpeningAudit.findMany({
      where: { companyId, status: OpeningAuditStatus.APPROVED },
      include: {
        warehouse: { select: { name: true } },
        submittedBy: { select: { name: true } },
        approvedBy: { select: { name: true } },
        createdBy: { select: { name: true } },
      },
      orderBy: { approvedAt: "desc" },
      take: 80,
    }),
    prisma.auditLog.findMany({
      where: {
        companyId,
        tableName: "inventory_opening_audits",
        action: "UPDATE",
      },
      include: { performer: { select: { name: true } } },
      orderBy: { performedAt: "desc" },
      take: 80,
    }),
  ]);

  const openingReasonMap = await buildOpeningStockApprovalReasonMap(
    prisma,
    approved.map((row) => row.id),
  );

  const approvedItems: ApprovalHistoryItem[] = approved.map((row) => ({
    id: `OPENING_STOCK:${row.id}`,
    type: "OPENING_STOCK" as const,
    moduleId: row.id,
    documentNo: row.auditNumber,
    subjectName: row.warehouse.name,
    reason: openingReasonMap.get(row.id) ?? "Opening stock audit",
    decision: "APPROVED" as const,
    requestedByName: row.submittedBy?.name ?? row.createdBy.name,
    decidedByName: row.approvedBy?.name ?? null,
    requestedAt: toIso(row.submittedAt ?? row.createdAt),
    decidedAt: toIso(row.approvedAt ?? row.updatedAt),
    href: `/inventory/audits/opening/${row.id}`,
  }));

  const auditIds = [
    ...new Set(
      rejectLogs
        .filter((log) => {
          const value = log.newValue as { decision?: string } | null;
          return value?.decision === "REJECTED";
        })
        .map((log) => log.recordId),
    ),
  ];
  const audits =
    auditIds.length === 0
      ? []
      : await prisma.inventoryOpeningAudit.findMany({
          where: { companyId, id: { in: auditIds } },
          include: {
            warehouse: { select: { name: true } },
            createdBy: { select: { name: true } },
          },
        });
  const auditMap = new Map(audits.map((row) => [row.id, row]));

  const rejectedItems: ApprovalHistoryItem[] = rejectLogs.flatMap((log) => {
    const value = log.newValue as { decision?: string; reason?: string } | null;
    if (value?.decision !== "REJECTED") return [];
    const audit = auditMap.get(log.recordId);
    if (!audit) return [];
    return [
      {
        id: `OPENING_STOCK_REJECT:${log.id}`,
        type: "OPENING_STOCK" as const,
        moduleId: audit.id,
        documentNo: audit.auditNumber,
        subjectName: audit.warehouse.name,
        reason: value.reason ? `Rejected: ${value.reason}` : "Opening stock audit rejected",
        decision: "REJECTED" as const,
        requestedByName: audit.createdBy.name,
        decidedByName: log.performer?.name ?? null,
        requestedAt: toIso(log.performedAt),
        decidedAt: toIso(log.performedAt),
        href: `/inventory/audits/opening/${audit.id}`,
      },
    ];
  });

  return [...approvedItems, ...rejectedItems];
}

async function listPanelDamageApprovalHistory(
  prisma: PrismaClient,
  companyId: string,
): Promise<ApprovalHistoryItem[]> {
  return listApprovalRequestHistory(
    prisma,
    companyId,
    ApprovalModuleType.PANEL_DAMAGE,
    "PANEL_DAMAGE",
  );
}

async function listIncomingLotEditApprovalHistory(
  prisma: PrismaClient,
  companyId: string,
): Promise<ApprovalHistoryItem[]> {
  return listApprovalRequestHistory(
    prisma,
    companyId,
    ApprovalModuleType.INCOMING_LOT_EDIT,
    "INCOMING_LOT_EDIT",
  );
}

async function loadModuleMeta(
  prisma: PrismaClient,
  companyId: string,
  moduleType: ApprovalModuleType,
  moduleIds: string[],
): Promise<Map<string, { documentNo: string; subjectName: string; reason: string; href: string }>> {
  const map = new Map<
    string,
    { documentNo: string; subjectName: string; reason: string; href: string }
  >();

  if (moduleType === ApprovalModuleType.QUOTATION) {
    const rows = await prisma.quotation.findMany({
      where: { companyId, id: { in: moduleIds } },
      include: { customer: { select: { customerName: true } } },
    });
    const reasonMap = await buildQuotationPriceApprovalReasonMap(
      prisma,
      rows.map((row) => row.id),
      "below_minimum",
    );
    for (const row of rows) {
      map.set(row.id, {
        documentNo: row.quotationNo,
        subjectName: row.customer.customerName,
        reason: reasonMap.get(row.id) ?? "Below-minimum pricing",
        href: `/sales/quotations/${row.id}`,
      });
    }
  } else if (
    moduleType === ApprovalModuleType.BOOKING ||
    moduleType === ApprovalModuleType.DISPATCH_TODAY ||
    moduleType === ApprovalModuleType.PI_CANCEL ||
    moduleType === ApprovalModuleType.PI_CREDIT ||
    moduleType === ApprovalModuleType.PI_CREDIT_ACCOUNTS
  ) {
    const rows = await prisma.proformaInvoice.findMany({
      where: { companyId, id: { in: moduleIds } },
      include: {
        customer: { select: { customerName: true } },
        warehouse: { select: { name: true } },
        payments: { select: { amount: true } },
      },
    });
    const dispatchTodayReasonMap =
      moduleType === ApprovalModuleType.DISPATCH_TODAY
        ? await buildDispatchTodayPlannedReasonMap(prisma, moduleIds)
        : new Map<string, string>();
    for (const row of rows) {
      const totalValue = decimalToNumber(row.totalValue);
      const totalPaid = row.payments.reduce(
        (sum, payment) => sum + decimalToNumber(payment.amount),
        0,
      );
      const outstanding = calculateOutstanding(totalValue, totalPaid);
      let reason = "PI cancellation";
      if (moduleType === ApprovalModuleType.BOOKING) {
        reason = formatPiBookingFallbackReason(
          totalValue,
          row.warehouse?.name ?? null,
        );
      } else if (moduleType === ApprovalModuleType.DISPATCH_TODAY) {
        reason =
          dispatchTodayReasonMap.get(row.id) ?? "Dispatch today approval";
      } else if (moduleType === ApprovalModuleType.PI_CREDIT) {
        reason = `PI credit (Sales Manager) · Outstanding ${formatInr(outstanding)} of ${formatInr(totalValue)}`;
      } else if (moduleType === ApprovalModuleType.PI_CREDIT_ACCOUNTS) {
        reason = `PI credit (Accounts) · Outstanding ${formatInr(outstanding)} of ${formatInr(totalValue)}`;
      }
      map.set(row.id, {
        documentNo: row.piNo,
        subjectName: row.customer.customerName,
        reason,
        href: `/sales/proforma-invoices/${row.id}`,
      });
    }
  } else if (moduleType === ApprovalModuleType.DC_CANCEL) {
    const rows = await prisma.dispatch.findMany({
      where: { companyId, id: { in: moduleIds } },
      include: { customer: { select: { customerName: true } } },
    });
    for (const row of rows) {
      map.set(row.id, {
        documentNo: row.dcNo,
        subjectName: row.customer.customerName,
        reason: "DC cancellation",
        href: `/inventory/dispatches/${row.id}`,
      });
    }
  } else if (moduleType === ApprovalModuleType.CROSS_COMPANY_TRANSFER) {
    const rows = await prisma.piCrossCompanyTransferPlan.findMany({
      where: { toCompanyId: companyId, id: { in: moduleIds } },
      include: {
        pi: { include: { customer: { select: { customerName: true } } } },
        fromCompany: { select: { code: true } },
      },
    });
    const transferReasonMap = await buildCrossCompanyTransferApprovalReasonMap(
      prisma,
      rows.map((row) => row.id),
    );
    for (const row of rows) {
      map.set(row.id, {
        documentNo: row.pi.piNo,
        subjectName: row.pi.customer.customerName,
        reason:
          transferReasonMap.get(row.id) ??
          `Cross-company transfer from ${row.fromCompany.code}`,
        href: `/sales/proforma-invoices/${row.piId}`,
      });
    }
  } else if (moduleType === ApprovalModuleType.PANEL_DAMAGE) {
    const rows = await prisma.inventoryDamageReport.findMany({
      where: { companyId, id: { in: moduleIds } },
      include: {
        product: { select: { displayName: true } },
        warehouse: { select: { name: true } },
      },
    });
    for (const row of rows) {
      map.set(row.id, {
        documentNo: row.serialNumber,
        subjectName: `${row.product.displayName} · ${row.warehouse.name}`,
        reason: `${DAMAGE_CATEGORY_LABELS[row.category]}: ${row.reason}`,
        href: `/inventory/damaged?highlight=${row.id}`,
      });
    }
  } else if (moduleType === ApprovalModuleType.INCOMING_LOT_EDIT) {
    const rows = await prisma.incomingLotChangeRequest.findMany({
      where: { companyId, id: { in: moduleIds } },
      include: {
        lot: { select: { lotNumber: true, warehouse: { select: { name: true } } } },
        previousProduct: { select: { displayName: true } },
        proposedProduct: { select: { displayName: true } },
      },
    });
    for (const row of rows) {
      const parts: string[] = [];
      if (row.previousProductId !== row.proposedProductId) {
        parts.push(
          `Product: ${row.previousProduct.displayName} → ${row.proposedProduct.displayName}`,
        );
      }
      if (Number(row.previousQuantity) !== Number(row.proposedQuantity)) {
        parts.push(
          `Qty: ${Number(row.previousQuantity)} → ${Number(row.proposedQuantity)}`,
        );
      }
      if (row.previousPurchaseInvoiceNo !== row.proposedPurchaseInvoiceNo) {
        parts.push(
          `Invoice: ${row.previousPurchaseInvoiceNo} → ${row.proposedPurchaseInvoiceNo}`,
        );
      }
      map.set(row.id, {
        documentNo: row.lot.lotNumber,
        subjectName: `${row.proposedProduct.displayName} · ${row.lot.warehouse.name}`,
        reason: parts.join(" · ") || "Receive-time lot edit",
        href: `/inventory/incoming/${row.lotId}`,
      });
    }
  } else if (moduleType === ApprovalModuleType.PI_EDIT) {
    const rows = await prisma.proformaInvoiceEditRequest.findMany({
      where: { companyId, id: { in: moduleIds } },
      include: {
        proformaInvoice: { select: { piNo: true } },
        proposedCustomer: { select: { customerName: true } },
      },
    });
    const reasonMap = await buildPiEditApprovalReasonMap(
      prisma,
      rows.map((row) => row.id),
    );
    for (const row of rows) {
      map.set(row.id, {
        documentNo: row.proformaInvoice.piNo,
        subjectName: row.proposedCustomer.customerName,
        reason: reasonMap.get(row.id) ?? "Proforma invoice edit",
        href: `/sales/proforma-invoices/${row.piId}`,
      });
    }
  } else if (moduleType === ApprovalModuleType.PROJECT_MATERIAL) {
    const rows = await prisma.project.findMany({
      where: { companyId, id: { in: moduleIds } },
      include: { proposal: { select: { proposalNo: true } } },
    });
    for (const row of rows) {
      map.set(row.id, {
        documentNo: row.projectNo,
        subjectName: `${row.customerName} · ${row.proposal?.proposalNo ?? "-"}`,
        reason: "Project material assignment",
        href: `/projects/execution/${row.id}`,
      });
    }
  }

  return map;
}

async function countPendingProductRateChangeApprovals(
  prisma: PrismaClient,
  userId: string,
): Promise<PendingCountBucket> {
  const count = await prisma.productRateChangeBatch.count({
    where: {
      status: ProductRateChangeBatchStatus.PENDING,
      signOffs: { none: { userId } },
    },
  });
  if (count === 0) return emptyCount("PRODUCT_RATE_CHANGE");

  const oldest = await prisma.productRateChangeBatch.findFirst({
    where: {
      status: ProductRateChangeBatchStatus.PENDING,
      signOffs: { none: { userId } },
    },
    orderBy: { submittedAt: "asc" },
    select: { submittedAt: true },
  });

  return {
    type: "PRODUCT_RATE_CHANGE",
    count,
    oldestAt: oldest?.submittedAt ?? null,
  };
}

async function listPendingProductRateChangeApprovals(
  prisma: PrismaClient,
  userId: string,
): Promise<PendingApprovalItem[]> {
  const batches = await prisma.productRateChangeBatch.findMany({
    where: {
      status: ProductRateChangeBatchStatus.PENDING,
      signOffs: { none: { userId } },
    },
    include: {
      createdBy: { select: { name: true } },
      lines: { select: { id: true } },
      signOffs: { select: { id: true } },
    },
    orderBy: { submittedAt: "desc" },
  });
  const signOffCounts = new Map(
    batches.map((batch) => [batch.id, batch.signOffs.length] as const),
  );
  const reasonMap = await buildProductRateChangeApprovalReasonMap(
    prisma,
    batches.map((batch) => batch.id),
    { signOffCounts },
  );

  return batches.map((batch) => ({
    id: `PRODUCT_RATE_CHANGE:${batch.id}`,
    type: "PRODUCT_RATE_CHANGE" as const,
    moduleId: batch.id,
    documentNo: batch.requestNumber,
    subjectName: `${batch.lines.length} product${batch.lines.length === 1 ? "" : "s"}`,
    reason: reasonMap.get(batch.id) ?? `Sign-off ${batch.signOffs.length}/2`,
    requestedByName: batch.createdBy.name,
    requestedAt: toIso(batch.submittedAt ?? batch.createdAt),
    href: `/masters/products/rate-changes/${batch.id}`,
    canReject: true,
  }));
}

async function listProductRateChangeApprovalHistory(
  prisma: PrismaClient,
): Promise<ApprovalHistoryItem[]> {
  const batches = await prisma.productRateChangeBatch.findMany({
    where: {
      status: {
        in: [ProductRateChangeBatchStatus.APPROVED, ProductRateChangeBatchStatus.REJECTED],
      },
    },
    include: {
      createdBy: { select: { name: true } },
      rejectedBy: { select: { name: true } },
      lines: { select: { id: true } },
      signOffs: {
        orderBy: { createdAt: "desc" },
        take: 1,
        include: { user: { select: { name: true } } },
      },
    },
    orderBy: { updatedAt: "desc" },
    take: 50,
  });
  const reasonMap = await buildProductRateChangeApprovalReasonMap(
    prisma,
    batches.map((batch) => batch.id),
  );

  return batches.map((batch) => {
    const approved = batch.status === ProductRateChangeBatchStatus.APPROVED;
    const decidedAt = approved
      ? (batch.appliedAt ?? batch.updatedAt)
      : (batch.rejectedAt ?? batch.updatedAt);
    const decidedByName = approved
      ? (batch.signOffs[0]?.user.name ?? null)
      : (batch.rejectedBy?.name ?? null);

    return {
      id: `PRODUCT_RATE_CHANGE:${batch.id}:${batch.status}`,
      type: "PRODUCT_RATE_CHANGE" as const,
      moduleId: batch.id,
      documentNo: batch.requestNumber,
      subjectName: `${batch.lines.length} product${batch.lines.length === 1 ? "" : "s"}`,
      reason: approved
        ? (reasonMap.get(batch.id) ?? "Product rates updated")
        : batch.rejectionReason
          ? `Rejected: ${batch.rejectionReason}`
          : (reasonMap.get(batch.id) ?? "Product rate change rejected"),
      decision: approved ? ("APPROVED" as const) : ("REJECTED" as const),
      requestedByName: batch.createdBy.name,
      decidedByName,
      requestedAt: toIso(batch.submittedAt ?? batch.createdAt),
      decidedAt: toIso(decidedAt),
      href: `/masters/products/rate-changes/${batch.id}`,
    };
  });
}

async function listPendingCustomerDeleteApprovals(
  prisma: PrismaClient,
): Promise<PendingApprovalItem[]> {
  const requests = await listPendingCustomerDeletions(prisma);
  return requests.map((request) => ({
    id: `CUSTOMER_DELETE:${request.id}`,
    type: "CUSTOMER_DELETE" as const,
    moduleId: request.id,
    documentNo: request.customer.customerCode,
    subjectName: request.customer.customerName,
    reason: request.reason,
    requestedByName: request.requestedBy.name,
    requestedAt: toIso(request.createdAt),
    href: `/sales/customers/${request.customerId}`,
    canReject: true,
  }));
}

async function listCustomerDeleteApprovalHistory(
  prisma: PrismaClient,
): Promise<ApprovalHistoryItem[]> {
  const requests = await listDecidedCustomerDeletions(prisma);
  return requests.map((request) => {
    const approved = request.status === "APPROVED";
    return {
      id: `CUSTOMER_DELETE:${request.id}:${request.status}`,
      type: "CUSTOMER_DELETE" as const,
      moduleId: request.id,
      documentNo: request.customer.customerCode,
      subjectName: request.customer.customerName,
      reason: approved
        ? request.reason
        : `Rejected: ${request.rejectionReason ?? "No reason given"}`,
      decision: approved ? ("APPROVED" as const) : ("REJECTED" as const),
      requestedByName: request.requestedBy.name,
      decidedByName: request.decidedBy?.name ?? null,
      requestedAt: toIso(request.createdAt),
      decidedAt: toIso(request.decidedAt ?? request.updatedAt),
      href: `/sales/customers/${request.customerId}`,
    };
  });
}
