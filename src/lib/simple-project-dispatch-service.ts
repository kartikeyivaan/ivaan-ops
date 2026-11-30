import {
  InventoryEventStatus,
  InventoryEventType,
  InventoryTransactionType,
  ProjectDispatchStatus,
  ProjectStatus,
  SerialStatus,
  type PrismaClient,
  type Prisma,
} from "@prisma/client";
import { writeAuditLogTx } from "@/lib/audit";
import { assertProjectsCompany } from "@/lib/company-scope";
import { decimalToNumber } from "@/lib/inventory";
import { toSignedInventoryQuantity } from "@/lib/inventory-events";
import {
  projectDispatchInclude,
  type ProjectDispatchRecord,
} from "@/lib/project-dispatch-service";
import { generateProjectDispatchNumber } from "@/lib/projects";
import {
  executeProjectDispatchStockMove,
  executeTransferBatches,
} from "@/lib/project-stock-service";
import { findJalgaonProjectsWarehouse } from "@/lib/project-service";
import { resolveStoredSerials } from "@/lib/serial-resolution";
import { findLiveOrLatestSerial } from "@/lib/serial-lifecycle";

export type SimpleDispatchSerialInput = {
  serialId: string;
  productId: string;
};

/** PRD v0.3: a project is Active unless it is Complete (CLOSED) or Dropped (DROPPED). */
export function isActiveProjectStatus(status: ProjectStatus): boolean {
  return status !== ProjectStatus.CLOSED && status !== ProjectStatus.DROPPED;
}

export type SimpleProjectStatusTarget = "ACTIVE" | "COMPLETE" | "DROPPED";

function serializeProjectDispatch(dispatch: ProjectDispatchRecord) {
  return {
    id: dispatch.id,
    dispatchNo: dispatch.dispatchNo,
    status: dispatch.status,
    vehicleNo: dispatch.vehicleNo,
    receiverName: dispatch.receiverName,
    receiverMobile: dispatch.receiverMobile,
    signatureData: dispatch.signatureData,
    remarks: dispatch.remarks,
    dispatchedAt: dispatch.dispatchedAt?.toISOString() ?? null,
    createdAt: dispatch.createdAt.toISOString(),
    project: dispatch.project,
    warehouse: dispatch.warehouse,
    createdBy: dispatch.createdBy,
    company: dispatch.company,
    lines: dispatch.lines.map((line) => ({
      id: line.id,
      materialLineId: line.materialLineId,
      qty: decimalToNumber(line.qty),
      kitProductId: line.kitProductId,
      kitProductName: line.kitProductName,
      kitBomQty: line.kitBomQty != null ? decimalToNumber(line.kitBomQty) : null,
      product: line.product,
      serials: line.serials.map((entry) => ({
        id: entry.serial.id,
        serialNumber: entry.serial.serialNumber,
      })),
    })),
    heading: `Projects Dispatch - ${dispatch.project.projectNo} - ${dispatch.project.customerName}`,
    serialCount: dispatch.lines.reduce((sum, line) => sum + line.serials.length, 0),
    /** PRD v0.3: no approval step on confirm, whatever the serial count. */
    requiresApproval: false,
  };
}

function normalizeProjectNo(projectNo: string): string {
  return projectNo.trim().replace(/\s+/g, " ");
}

export async function findProjectByProjectNo(
  prisma: PrismaClient,
  companyId: string,
  projectNo: string,
) {
  const normalized = normalizeProjectNo(projectNo);
  if (!normalized) throw new Error("PROJECT_NO_REQUIRED");

  // Soft-deleted projects no longer reserve their register number.
  const project = await prisma.project.findFirst({
    where: {
      companyId,
      deletedAt: null,
      projectNo: { equals: normalized, mode: "insensitive" },
    },
    select: {
      id: true,
      projectNo: true,
      customerName: true,
      customerMobile: true,
      siteAddress: true,
      status: true,
      warehouseId: true,
      proposal: { select: { proposalNo: true } },
    },
  });

  return project;
}

/** Project picker: only Active projects (PRD: Complete and Dropped never appear). */
export async function listActiveProjectsForDispatch(
  prisma: PrismaClient,
  companyId: string,
  q?: string,
) {
  const term = q?.trim();
  const where: Prisma.ProjectWhereInput = {
    companyId,
    deletedAt: null,
    status: { notIn: [ProjectStatus.CLOSED, ProjectStatus.DROPPED] },
  };
  if (term) {
    where.OR = [
      { projectNo: { contains: term, mode: "insensitive" } },
      { customerName: { contains: term, mode: "insensitive" } },
      { customerMobile: { contains: term } },
    ];
  }

  return prisma.project.findMany({
    where,
    select: {
      id: true,
      projectNo: true,
      customerName: true,
      customerMobile: true,
      siteAddress: true,
      status: true,
    },
    orderBy: { projectNo: "asc" },
    take: 50,
  });
}

export async function createMinimalProject(
  prisma: PrismaClient,
  input: {
    companyId: string;
    companyCode: string;
    projectNo: string;
    customerName: string;
    customerMobile: string;
    siteAddress: string;
    createdById: string;
  },
) {
  assertProjectsCompany({ code: input.companyCode });

  const projectNo = normalizeProjectNo(input.projectNo);
  const customerName = input.customerName.trim();
  const customerMobile = input.customerMobile.trim();
  const siteAddress = input.siteAddress.trim();
  if (!projectNo) throw new Error("PROJECT_NO_REQUIRED");
  if (!customerName) throw new Error("CUSTOMER_NAME_REQUIRED");
  if (!/^\d{10}$/.test(customerMobile)) throw new Error("MOBILE_INVALID");
  if (!siteAddress) throw new Error("LOCATION_REQUIRED");

  const existing = await findProjectByProjectNo(prisma, input.companyId, projectNo);
  if (existing) throw new Error("PROJECT_NO_EXISTS");

  const warehouse = await findJalgaonProjectsWarehouse(prisma, input.companyId);

  return prisma.$transaction(async (tx) => {
    const project = await tx.project.create({
      data: {
        projectNo,
        companyId: input.companyId,
        proposalId: null,
        revisionId: null,
        warehouseId: warehouse.id,
        customerName,
        customerMobile,
        siteAddress,
        status: ProjectStatus.OPEN,
        createdById: input.createdById,
        updatedById: input.createdById,
        assignment: { create: {} },
      },
      select: {
        id: true,
        projectNo: true,
        customerName: true,
        customerMobile: true,
        siteAddress: true,
        status: true,
        warehouseId: true,
        proposal: { select: { proposalNo: true } },
      },
    });

    await writeAuditLogTx(tx, {
      tableName: "projects",
      recordId: project.id,
      action: "CREATE",
      performedBy: input.createdById,
      companyId: input.companyId,
      newValue: { projectNo, customerName, channel: "SIMPLE_PROJECT_DISPATCH" },
      reference: projectNo,
    });

    return project;
  });
}

async function describeUnavailableSerial(
  prisma: PrismaClient,
  serial: { id: string; status: SerialStatus },
): Promise<string> {
  if (serial.status === SerialStatus.DISPATCHED) {
    const projectRow = await prisma.projectDispatchLineSerial.findFirst({
      where: {
        serialId: serial.id,
        dispatchLine: {
          dispatch: { status: { not: ProjectDispatchStatus.CANCELLED } },
        },
      },
      select: {
        dispatchLine: {
          select: {
            dispatch: {
              select: {
                dispatchNo: true,
                project: { select: { projectNo: true, customerName: true } },
              },
            },
          },
        },
      },
    });
    if (projectRow) {
      const d = projectRow.dispatchLine.dispatch;
      return `Already dispatched on ${d.dispatchNo} to project ${d.project.projectNo} (${d.project.customerName}). Cancel that DC first to dispatch this serial again.`;
    }
    return "Already dispatched out of stock.";
  }
  if (serial.status === SerialStatus.BOOKED) {
    return "Booked against a sales order.";
  }
  if (serial.status === SerialStatus.DAMAGED) {
    return "Marked damaged and removed from sellable stock.";
  }
  if (serial.status === SerialStatus.DAMAGE_PENDING) {
    return "A damage report is pending approval for this serial.";
  }
  if (serial.status === SerialStatus.REMOVED) {
    return "Removed from stock.";
  }
  return `Not available (status ${serial.status}).`;
}

/** Mixed paste lookup — any warehouse/company; duplicates auto-dropped with warning. */
export async function lookupSerialsForSimpleProjectDispatch(
  prisma: PrismaClient,
  input: { companyId: string; projectId: string; serialNumbers: string[] },
) {
  const project = await prisma.project.findFirst({
    where: { id: input.projectId, companyId: input.companyId },
    select: { id: true },
  });
  if (!project) throw new Error("NOT_FOUND");

  const valid: Array<{
    id: string;
    serialNumber: string;
    product: { id: string; displayName: string; serialTracking: boolean };
    warehouse: { id: string; name: string } | null;
  }> = [];
  const invalid: Array<{ serialNumber: string; reason: string }> = [];
  const duplicatesRemoved: string[] = [];
  const seen = new Set<string>();

  for (const serialNumber of await resolveStoredSerials(prisma, input.serialNumbers)) {
    if (seen.has(serialNumber)) {
      duplicatesRemoved.push(serialNumber);
      continue;
    }
    seen.add(serialNumber);

    const serial = await findLiveOrLatestSerial(prisma, serialNumber, {
      product: {
        select: { id: true, displayName: true, serialTracking: true },
      },
      currentWarehouse: { select: { id: true, name: true } },
    });

    if (!serial) {
      invalid.push({ serialNumber, reason: "Serial not found in the system." });
      continue;
    }

    if (!serial.product.serialTracking) {
      invalid.push({
        serialNumber,
        reason: "Product is not serial-tracked. Project Dispatch supports serials only.",
      });
      continue;
    }

    if (serial.status !== SerialStatus.AVAILABLE) {
      invalid.push({
        serialNumber,
        reason: await describeUnavailableSerial(prisma, serial),
      });
      continue;
    }

    valid.push({
      id: serial.id,
      serialNumber: serial.serialNumber,
      product: serial.product,
      warehouse: serial.currentWarehouse,
    });
  }

  const grouped = new Map<
    string,
    {
      productId: string;
      productName: string;
      qty: number;
      serials: Array<{ id: string; serialNumber: string; warehouseName: string | null }>;
    }
  >();

  for (const row of valid) {
    const existing = grouped.get(row.product.id);
    const entry = {
      id: row.id,
      serialNumber: row.serialNumber,
      warehouseName: row.warehouse?.name ?? null,
    };
    if (existing) {
      existing.qty += 1;
      existing.serials.push(entry);
    } else {
      grouped.set(row.product.id, {
        productId: row.product.id,
        productName: row.product.displayName,
        qty: 1,
        serials: [entry],
      });
    }
  }

  return {
    valid,
    invalid,
    duplicatesRemoved,
    groups: [...grouped.values()],
  };
}

function groupSerialInputsByProduct(
  serials: SimpleDispatchSerialInput[],
): Array<{ productId: string; serialIds: string[]; qty: number }> {
  const map = new Map<string, string[]>();
  for (const row of serials) {
    const list = map.get(row.productId) ?? [];
    list.push(row.serialId);
    map.set(row.productId, list);
  }
  return [...map.entries()].map(([productId, serialIds]) => ({
    productId,
    serialIds,
    qty: serialIds.length,
  }));
}

async function validateSimpleSerialSelection(
  prisma: PrismaClient | Prisma.TransactionClient,
  input: { companyId: string; serials: SimpleDispatchSerialInput[] },
) {
  if (input.serials.length === 0) throw new Error("LINES_REQUIRED");

  const serialIds = input.serials.map((row) => row.serialId);
  if (new Set(serialIds).size !== serialIds.length) {
    throw new Error("INVALID_SERIAL_SELECTION");
  }

  const rows = await prisma.inventorySerial.findMany({
    where: { id: { in: serialIds } },
    include: {
      product: { select: { id: true, serialTracking: true, displayName: true } },
    },
  });
  if (rows.length !== serialIds.length) throw new Error("INVALID_SERIAL_SELECTION");

  for (const expected of input.serials) {
    const row = rows.find((serial) => serial.id === expected.serialId);
    if (!row) throw new Error("INVALID_SERIAL_SELECTION");
    if (row.productId !== expected.productId) throw new Error("INVALID_SERIAL_SELECTION");
    if (!row.product.serialTracking) throw new Error("SERIAL_REQUIRED");
    if (row.status !== SerialStatus.AVAILABLE) throw new Error("INVALID_SERIAL_SELECTION");
  }

  return rows;
}

function assertProjectActiveForDispatch(status: ProjectStatus) {
  if (!isActiveProjectStatus(status)) throw new Error("PROJECT_CLOSED");
}

export async function createSimpleProjectDispatch(
  prisma: PrismaClient,
  input: {
    companyId: string;
    projectId: string;
    createdById: string;
    receiverName?: string;
    receiverMobile?: string;
    remarks?: string;
    serials: SimpleDispatchSerialInput[];
  },
) {
  const project = await prisma.project.findFirst({
    where: { id: input.projectId, companyId: input.companyId, deletedAt: null },
    include: { company: true },
  });
  if (!project) throw new Error("NOT_FOUND");
  assertProjectsCompany(project.company);
  assertProjectActiveForDispatch(project.status);

  await validateSimpleSerialSelection(prisma, {
    companyId: input.companyId,
    serials: input.serials,
  });

  const lineGroups = groupSerialInputsByProduct(input.serials);
  const dispatchNo = await generateProjectDispatchNumber(
    prisma,
    project.company.code,
    input.companyId,
  );

  return prisma.$transaction(
    async (tx) => {
      const dispatch = await tx.projectDispatch.create({
        data: {
          dispatchNo,
          projectId: project.id,
          companyId: input.companyId,
          warehouseId: project.warehouseId,
          status: ProjectDispatchStatus.DRAFT,
          receiverName: input.receiverName?.trim() || null,
          receiverMobile: input.receiverMobile?.trim() || null,
          remarks: input.remarks,
          createdById: input.createdById,
          lines: {
            create: lineGroups.map((group, index) => ({
              materialLineId: null,
              productId: group.productId,
              qty: group.qty,
              sortOrder: index,
              serials: {
                create: group.serialIds.map((serialId) => ({ serialId })),
              },
            })),
          },
        },
        include: projectDispatchInclude,
      });

      await writeAuditLogTx(tx, {
        tableName: "project_dispatches",
        recordId: dispatch.id,
        action: "CREATE",
        newValue: {
          dispatchNo: dispatch.dispatchNo,
          status: dispatch.status,
          channel: "SIMPLE",
          serialCount: input.serials.length,
        },
        performedBy: input.createdById,
        companyId: input.companyId,
        reference: dispatch.dispatchNo,
      });

      return serializeProjectDispatch(dispatch);
    },
    { maxWait: 10_000, timeout: 60_000 },
  );
}

export async function updateSimpleProjectDispatchDraft(
  prisma: PrismaClient,
  input: {
    companyId: string;
    dispatchId: string;
    performedById: string;
    receiverName?: string;
    receiverMobile?: string;
    remarks?: string;
    serials: SimpleDispatchSerialInput[];
  },
) {
  const existing = await prisma.projectDispatch.findFirst({
    where: { id: input.dispatchId, companyId: input.companyId },
    include: { project: { include: { company: true } } },
  });
  if (!existing) throw new Error("NOT_FOUND");
  assertProjectsCompany(existing.project.company);
  if (
    existing.status !== ProjectDispatchStatus.DRAFT &&
    existing.status !== ProjectDispatchStatus.PENDING_APPROVAL
  ) {
    throw new Error("INVALID_STATUS");
  }
  assertProjectActiveForDispatch(existing.project.status);

  await validateSimpleSerialSelection(prisma, {
    companyId: input.companyId,
    serials: input.serials,
  });

  const lineGroups = groupSerialInputsByProduct(input.serials);

  return prisma.$transaction(
    async (tx) => {
      await tx.projectDispatchLine.deleteMany({ where: { dispatchId: existing.id } });

      const dispatch = await tx.projectDispatch.update({
        where: { id: existing.id },
        data: {
          status: ProjectDispatchStatus.DRAFT,
          receiverName: input.receiverName?.trim() || null,
          receiverMobile: input.receiverMobile?.trim() || null,
          remarks: input.remarks,
          lines: {
            create: lineGroups.map((group, index) => ({
              materialLineId: null,
              productId: group.productId,
              qty: group.qty,
              sortOrder: index,
              serials: {
                create: group.serialIds.map((serialId) => ({ serialId })),
              },
            })),
          },
        },
        include: projectDispatchInclude,
      });

      await writeAuditLogTx(tx, {
        tableName: "project_dispatches",
        recordId: dispatch.id,
        action: "UPDATE",
        oldValue: { status: existing.status },
        newValue: {
          status: dispatch.status,
          serialCount: input.serials.length,
          channel: "SIMPLE",
        },
        performedBy: input.performedById,
        companyId: input.companyId,
        reference: dispatch.dispatchNo,
      });

      return serializeProjectDispatch(dispatch);
    },
    { maxWait: 10_000, timeout: 60_000 },
  );
}

async function confirmSimpleProjectDispatchTx(
  tx: Prisma.TransactionClient,
  input: { companyId: string; dispatchId: string; performedById: string },
) {
  const dispatch = await tx.projectDispatch.findFirst({
    where: { id: input.dispatchId, companyId: input.companyId },
    include: {
      project: { include: { company: true } },
      lines: {
        include: {
          product: true,
          serials: true,
        },
      },
    },
  });
  if (!dispatch) throw new Error("NOT_FOUND");
  assertProjectsCompany(dispatch.project.company);
  assertProjectActiveForDispatch(dispatch.project.status);
  if (!dispatch.receiverName?.trim()) throw new Error("RECEIVER_NAME_REQUIRED");
  if (!dispatch.receiverMobile || !/^\d{10}$/.test(dispatch.receiverMobile)) {
    throw new Error("RECEIVER_MOBILE_REQUIRED");
  }
  if (dispatch.lines.length === 0) throw new Error("LINES_REQUIRED");

  const serialCount = dispatch.lines.reduce((sum, line) => sum + line.serials.length, 0);
  if (serialCount === 0) throw new Error("LINES_REQUIRED");

  // Confirm from DRAFT (or legacy PENDING_APPROVAL). No approval step for any size.
  if (
    dispatch.status !== ProjectDispatchStatus.DRAFT &&
    dispatch.status !== ProjectDispatchStatus.PENDING_APPROVAL
  ) {
    throw new Error("INVALID_STATUS");
  }

  for (const line of dispatch.lines) {
    if (!line.product.serialTracking) throw new Error("SERIAL_REQUIRED");
    const qty = decimalToNumber(line.qty);
    if (line.serials.length !== qty) throw new Error("SERIAL_REQUIRED");

    // Record where each serial sits before it is auto-transferred into ISE Projects WH,
    // so a cancel can return it to the same company and warehouse.
    const originRows = await tx.inventorySerial.findMany({
      where: { id: { in: line.serials.map((entry) => entry.serialId) } },
      select: {
        id: true,
        currentWarehouseId: true,
        lot: { select: { companyId: true } },
      },
    });
    const originBySerialId = new Map(originRows.map((row) => [row.id, row]));
    for (const entry of line.serials) {
      const origin = originBySerialId.get(entry.serialId);
      await tx.projectDispatchLineSerial.update({
        where: { id: entry.id },
        data: {
          originCompanyId: origin?.lot.companyId ?? null,
          originWarehouseId: origin?.currentWarehouseId ?? null,
        },
      });
    }

    await executeProjectDispatchStockMove(tx, {
      projectCompanyId: input.companyId,
      projectsWarehouseId: dispatch.warehouseId,
      productId: line.productId,
      serialTracking: true,
      qty,
      serialIds: line.serials.map((entry) => entry.serialId),
      stockSourceLog: null,
      performedById: input.performedById,
      referenceNote: `Project dispatch staging for ${dispatch.dispatchNo}`,
      allowAnySourceWarehouse: true,
    });

    await tx.inventoryTransaction.create({
      data: {
        transactionType: InventoryTransactionType.DISPATCH,
        companyId: input.companyId,
        productId: line.productId,
        qty,
        fromWarehouseId: dispatch.warehouseId,
        referenceType: "PROJECT_DISPATCH",
        referenceId: dispatch.id,
        notes: `Project dispatch on ${dispatch.dispatchNo}`,
        createdById: input.performedById,
      },
    });

    await tx.inventoryEvent.create({
      data: {
        companyId: input.companyId,
        warehouseId: dispatch.warehouseId,
        productId: line.productId,
        eventType: InventoryEventType.ACTUAL_DISPATCH,
        quantity: qty,
        quantityEffect: toSignedInventoryQuantity(InventoryEventType.ACTUAL_DISPATCH, qty),
        effectiveDate: new Date(),
        sourceType: "PROJECT_DISPATCH",
        sourceId: dispatch.id,
        sourceNumber: dispatch.dispatchNo,
        status: InventoryEventStatus.COMPLETED,
        createdById: input.performedById,
      },
    });
  }

  const nextProjectStatus =
    dispatch.project.status === ProjectStatus.FULLY_DISPATCHED
      ? ProjectStatus.FULLY_DISPATCHED
      : ProjectStatus.PARTIALLY_DISPATCHED;

  await tx.project.update({
    where: { id: dispatch.projectId },
    data: {
      status: nextProjectStatus,
      updatedById: input.performedById,
    },
  });

  const updated = await tx.projectDispatch.update({
    where: { id: dispatch.id },
    data: {
      status: ProjectDispatchStatus.DISPATCHED,
      dispatchedAt: new Date(),
    },
    include: projectDispatchInclude,
  });

  await writeAuditLogTx(tx, {
    tableName: "project_dispatches",
    recordId: dispatch.id,
    action: "UPDATE",
    oldValue: { status: dispatch.status },
    newValue: { status: ProjectDispatchStatus.DISPATCHED, channel: "SIMPLE" },
    performedBy: input.performedById,
    companyId: input.companyId,
    reference: dispatch.dispatchNo,
  });

  return serializeProjectDispatch(updated);
}

export async function confirmSimpleProjectDispatch(
  prisma: PrismaClient,
  input: { companyId: string; dispatchId: string; performedById: string },
) {
  return prisma.$transaction((tx) => confirmSimpleProjectDispatchTx(tx, input), {
    maxWait: 10_000,
    timeout: 60_000,
  });
}

/**
 * Cancel a DRAFT / PENDING draft directly (no stock was moved).
 * A DISPATCHED DC cannot be cancelled here: it needs a cancel request and Super Admin approval.
 */
export async function cancelSimpleProjectDispatch(
  prisma: PrismaClient,
  input: { companyId: string; dispatchId: string; performedById: string },
) {
  return prisma.$transaction(
    async (tx) => {
      const dispatch = await tx.projectDispatch.findFirst({
        where: { id: input.dispatchId, companyId: input.companyId },
        include: { project: { include: { company: true } } },
      });
      if (!dispatch) throw new Error("NOT_FOUND");
      assertProjectsCompany(dispatch.project.company);

      if (dispatch.status === ProjectDispatchStatus.DISPATCHED) {
        throw new Error("CANCEL_REQUEST_REQUIRED");
      }
      if (
        dispatch.status !== ProjectDispatchStatus.DRAFT &&
        dispatch.status !== ProjectDispatchStatus.PENDING_APPROVAL
      ) {
        throw new Error("INVALID_STATUS");
      }

      const updated = await tx.projectDispatch.update({
        where: { id: dispatch.id },
        data: { status: ProjectDispatchStatus.CANCELLED },
        include: projectDispatchInclude,
      });
      await writeAuditLogTx(tx, {
        tableName: "project_dispatches",
        recordId: dispatch.id,
        action: "UPDATE",
        oldValue: { status: dispatch.status },
        newValue: { status: ProjectDispatchStatus.CANCELLED },
        performedBy: input.performedById,
        companyId: input.companyId,
        reference: dispatch.dispatchNo,
      });
      return serializeProjectDispatch(updated);
    },
    { maxWait: 10_000, timeout: 60_000 },
  );
}

/** Anyone in the channel can request cancel of a DISPATCHED DC. A reason is mandatory. */
export async function requestSimpleProjectDispatchCancel(
  prisma: PrismaClient,
  input: { companyId: string; dispatchId: string; performedById: string; reason: string },
) {
  const reason = input.reason.trim();
  if (!reason) throw new Error("CANCEL_REASON_REQUIRED");

  return prisma.$transaction(
    async (tx) => {
      const dispatch = await tx.projectDispatch.findFirst({
        where: { id: input.dispatchId, companyId: input.companyId },
        include: { project: { include: { company: true } } },
      });
      if (!dispatch) throw new Error("NOT_FOUND");
      assertProjectsCompany(dispatch.project.company);
      if (dispatch.status !== ProjectDispatchStatus.DISPATCHED) throw new Error("INVALID_STATUS");

      const now = new Date();
      const updated = await tx.projectDispatch.update({
        where: { id: dispatch.id },
        data: {
          status: ProjectDispatchStatus.CANCEL_PENDING,
          cancelReason: reason,
          cancelRequestedBy: input.performedById,
          cancelRequestedAt: now,
          cancelDecidedBy: null,
          cancelDecidedAt: null,
          cancelRemarks: null,
        },
        include: projectDispatchInclude,
      });
      await writeAuditLogTx(tx, {
        tableName: "project_dispatches",
        recordId: dispatch.id,
        action: "UPDATE",
        oldValue: { status: ProjectDispatchStatus.DISPATCHED },
        newValue: { status: ProjectDispatchStatus.CANCEL_PENDING, reason },
        performedBy: input.performedById,
        companyId: input.companyId,
        reference: dispatch.dispatchNo,
      });
      return serializeProjectDispatch(updated);
    },
    { maxWait: 10_000, timeout: 60_000 },
  );
}

/**
 * Decide a cancel request. Only Super Admin may decide (enforced by the route).
 * Any Super Admin may decide, including the one who requested it.
 */
export async function decideSimpleProjectDispatchCancel(
  prisma: PrismaClient,
  input: {
    companyId: string;
    dispatchId: string;
    performedById: string;
    approve: boolean;
    remarks?: string;
  },
) {
  return prisma.$transaction(
    async (tx) => {
      const dispatch = await tx.projectDispatch.findFirst({
        where: { id: input.dispatchId, companyId: input.companyId },
        include: {
          project: { include: { company: true } },
          lines: {
            include: {
              product: { select: { id: true, serialTracking: true } },
              serials: {
                include: {
                  serial: {
                    select: { id: true, serialNumber: true, status: true, currentWarehouseId: true },
                  },
                },
              },
            },
          },
        },
      });
      if (!dispatch) throw new Error("NOT_FOUND");
      assertProjectsCompany(dispatch.project.company);
      if (dispatch.status !== ProjectDispatchStatus.CANCEL_PENDING) {
        throw new Error("INVALID_STATUS");
      }

      const now = new Date();
      const remarks = input.remarks?.trim() || null;

      if (!input.approve) {
        const updated = await tx.projectDispatch.update({
          where: { id: dispatch.id },
          data: {
            status: ProjectDispatchStatus.DISPATCHED,
            cancelDecidedBy: input.performedById,
            cancelDecidedAt: now,
            cancelRemarks: remarks,
          },
          include: projectDispatchInclude,
        });
        await writeAuditLogTx(tx, {
          tableName: "project_dispatches",
          recordId: dispatch.id,
          action: "UPDATE",
          oldValue: { status: ProjectDispatchStatus.CANCEL_PENDING },
          newValue: { status: ProjectDispatchStatus.DISPATCHED, decision: "REJECTED", remarks },
          performedBy: input.performedById,
          companyId: input.companyId,
          reference: dispatch.dispatchNo,
        });
        return serializeProjectDispatch(updated);
      }

      const restocked = await restockDispatchedSerialsTx(tx, dispatch, input.performedById);

      const updated = await tx.projectDispatch.update({
        where: { id: dispatch.id },
        data: {
          status: ProjectDispatchStatus.CANCELLED,
          cancelDecidedBy: input.performedById,
          cancelDecidedAt: now,
          cancelRemarks: remarks,
        },
        include: projectDispatchInclude,
      });
      await writeAuditLogTx(tx, {
        tableName: "project_dispatches",
        recordId: dispatch.id,
        action: "UPDATE",
        oldValue: { status: ProjectDispatchStatus.CANCEL_PENDING },
        newValue: {
          status: ProjectDispatchStatus.CANCELLED,
          decision: "APPROVED",
          remarks,
          restockedSerials: restocked.serialCount,
          returnedToOrigin: restocked.returnedToOriginCount,
        },
        performedBy: input.performedById,
        companyId: input.companyId,
        reference: dispatch.dispatchNo,
      });
      return serializeProjectDispatch(updated);
    },
    { maxWait: 10_000, timeout: 60_000 },
  );
}

type RestockDispatch = {
  id: string;
  dispatchNo: string;
  companyId: string;
  warehouseId: string;
  lines: Array<{
    productId: string;
    product: { serialTracking: boolean };
    serials: Array<{
      originCompanyId: string | null;
      originWarehouseId: string | null;
      serial: { id: string; status: SerialStatus; currentWarehouseId: string };
    }>;
  }>;
};

/**
 * Put every serial of a cancelled DC back into stock. Serials are returned to the company and
 * warehouse recorded at dispatch (internal transfer back). Serials without a recorded origin stay
 * in Projects WH (legacy dispatches). Refuses if any serial has since moved or been sold.
 */
async function restockDispatchedSerialsTx(
  tx: Prisma.TransactionClient,
  dispatch: RestockDispatch,
  performedById: string,
): Promise<{ serialCount: number; returnedToOriginCount: number }> {
  const releaseIds: string[] = [];
  const returnGroups = new Map<
    string,
    { companyId: string; warehouseId: string; productId: string; serialIds: string[] }
  >();

  for (const line of dispatch.lines) {
    if (!line.product.serialTracking) throw new Error("CANCEL_NON_SERIAL_UNSUPPORTED");
    for (const row of line.serials) {
      const serial = row.serial;
      if (serial.status !== SerialStatus.DISPATCHED) throw new Error("CANCEL_STOCK_MOVED");
      if (serial.currentWarehouseId !== dispatch.warehouseId) throw new Error("CANCEL_STOCK_MOVED");
      releaseIds.push(serial.id);

      const originCompanyId = row.originCompanyId;
      const originWarehouseId = row.originWarehouseId;
      if (!originCompanyId || !originWarehouseId || originWarehouseId === dispatch.warehouseId) {
        continue;
      }
      const key = `${originCompanyId}|${originWarehouseId}|${line.productId}`;
      const group = returnGroups.get(key) ?? {
        companyId: originCompanyId,
        warehouseId: originWarehouseId,
        productId: line.productId,
        serialIds: [],
      };
      group.serialIds.push(serial.id);
      returnGroups.set(key, group);
    }
  }

  if (releaseIds.length > 0) {
    await tx.inventorySerial.updateMany({
      where: { id: { in: releaseIds } },
      data: { status: SerialStatus.AVAILABLE },
    });
  }

  await tx.inventoryTransaction.deleteMany({
    where: { referenceType: "PROJECT_DISPATCH", referenceId: dispatch.id },
  });

  await tx.inventoryEvent.updateMany({
    where: {
      sourceType: "PROJECT_DISPATCH",
      sourceId: dispatch.id,
      status: { not: InventoryEventStatus.CANCELLED },
    },
    data: { status: InventoryEventStatus.CANCELLED },
  });

  let returnedToOriginCount = 0;
  for (const group of returnGroups.values()) {
    await executeTransferBatches(tx, {
      batches: [
        {
          fromCompanyId: dispatch.companyId,
          fromWarehouseId: dispatch.warehouseId,
          lines: [
            {
              productId: group.productId,
              qty: group.serialIds.length,
              serialIds: group.serialIds,
            },
          ],
        },
      ],
      toCompanyId: group.companyId,
      toWarehouseId: group.warehouseId,
      performedById,
      referenceNote: `Cancel of ${dispatch.dispatchNo}: return to origin warehouse`,
    });
    returnedToOriginCount += group.serialIds.length;
  }

  return { serialCount: releaseIds.length, returnedToOriginCount };
}

/**
 * Set a project's Active / Complete / Dropped state. Reversible. Completing or dropping is blocked
 * while any draft or pending dispatch exists.
 */
export async function setSimpleProjectStatus(
  prisma: PrismaClient,
  input: {
    companyId: string;
    projectId: string;
    performedById: string;
    target: SimpleProjectStatusTarget;
  },
) {
  return prisma.$transaction(
    async (tx) => {
      const project = await tx.project.findFirst({
        where: { id: input.projectId, companyId: input.companyId, deletedAt: null },
        include: { company: true },
      });
      if (!project) throw new Error("NOT_FOUND");
      assertProjectsCompany(project.company);

      if (input.target !== "ACTIVE") {
        const openDrafts = await tx.projectDispatch.count({
          where: {
            projectId: project.id,
            status: {
              in: [ProjectDispatchStatus.DRAFT, ProjectDispatchStatus.PENDING_APPROVAL],
            },
          },
        });
        if (openDrafts > 0) throw new Error("PROJECT_HAS_OPEN_DRAFT");
      }

      let nextStatus: ProjectStatus;
      if (input.target === "COMPLETE") {
        nextStatus = ProjectStatus.CLOSED;
      } else if (input.target === "DROPPED") {
        nextStatus = ProjectStatus.DROPPED;
      } else {
        const confirmed = await tx.projectDispatch.count({
          where: { projectId: project.id, status: ProjectDispatchStatus.DISPATCHED },
        });
        nextStatus = confirmed > 0 ? ProjectStatus.PARTIALLY_DISPATCHED : ProjectStatus.OPEN;
      }

      const updated = await tx.project.update({
        where: { id: project.id },
        data: { status: nextStatus, updatedById: input.performedById },
        select: { id: true, projectNo: true, status: true },
      });

      await writeAuditLogTx(tx, {
        tableName: "projects",
        recordId: project.id,
        action: "UPDATE",
        oldValue: { status: project.status },
        newValue: { status: nextStatus, target: input.target },
        performedBy: input.performedById,
        companyId: input.companyId,
        reference: project.projectNo,
      });

      return updated;
    },
    { maxWait: 10_000, timeout: 60_000 },
  );
}

/**
 * Soft-delete a project. Allowed only when every dispatch is CANCELLED (or there are none).
 * A Dropped project additionally needs a Super Admin approver id (the route checks the role).
 */
export async function deleteSimpleProject(
  prisma: PrismaClient,
  input: {
    companyId: string;
    projectId: string;
    performedById: string;
    approvedById?: string | null;
  },
) {
  return prisma.$transaction(
    async (tx) => {
      const project = await tx.project.findFirst({
        where: { id: input.projectId, companyId: input.companyId, deletedAt: null },
        include: { company: true },
      });
      if (!project) throw new Error("NOT_FOUND");
      assertProjectsCompany(project.company);

      const liveDispatches = await tx.projectDispatch.count({
        where: { projectId: project.id, status: { not: ProjectDispatchStatus.CANCELLED } },
      });
      if (liveDispatches > 0) throw new Error("PROJECT_HAS_DISPATCHES");

      if (project.status === ProjectStatus.DROPPED && !input.approvedById) {
        throw new Error("SUPER_ADMIN_APPROVAL_REQUIRED");
      }

      const deleted = await tx.project.update({
        where: { id: project.id },
        data: { deletedAt: new Date(), updatedById: input.performedById },
        select: { id: true, projectNo: true },
      });

      await writeAuditLogTx(tx, {
        tableName: "projects",
        recordId: project.id,
        action: "CANCEL",
        oldValue: { status: project.status, projectNo: project.projectNo },
        newValue: { deletedAt: "soft", approvedById: input.approvedById ?? null },
        performedBy: input.performedById,
        companyId: input.companyId,
        reference: project.projectNo,
      });

      return deleted;
    },
    { maxWait: 10_000, timeout: 60_000 },
  );
}

export async function getSimpleProjectDispatch(
  prisma: PrismaClient,
  companyId: string,
  dispatchId: string,
) {
  const dispatch = await prisma.projectDispatch.findFirst({
    where: { id: dispatchId, companyId },
    include: projectDispatchInclude,
  });
  if (!dispatch) throw new Error("NOT_FOUND");
  return serializeProjectDispatch(dispatch);
}

export async function listSimpleProjectDispatches(
  prisma: PrismaClient,
  companyId: string,
  filters?: { projectId?: string; q?: string },
) {
  const where: Prisma.ProjectDispatchWhereInput = { companyId };
  if (filters?.projectId) where.projectId = filters.projectId;
  if (filters?.q?.trim()) {
    const q = filters.q.trim();
    where.OR = [
      { dispatchNo: { contains: q, mode: "insensitive" } },
      { project: { projectNo: { contains: q, mode: "insensitive" } } },
      { project: { customerName: { contains: q, mode: "insensitive" } } },
    ];
  }

  const rows = await prisma.projectDispatch.findMany({
    where,
    include: projectDispatchInclude,
    orderBy: { createdAt: "desc" },
    take: 100,
  });

  return rows.map(serializeProjectDispatch);
}
