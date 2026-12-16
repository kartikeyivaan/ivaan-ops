import { NextResponse } from "next/server";
import { describeEarlyInvoiceError } from "@/lib/early-invoice-errors";
import { auth } from "@/lib/auth";
import { canApprovePiEdit } from "@/lib/pi-permissions";
import { approveProformaInvoiceEditByRequestId, describePiEditError } from "@/lib/pi-service";
import { prisma } from "@/lib/prisma";
import { approvePiCancelSchema } from "@/lib/validations";
import { requireApprovalCompany } from "@/lib/session";

function errorResponse(code: string, message: string, status: number, details?: unknown) {
  return NextResponse.json({ code, message, details }, { status });
}

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  const session = await auth();
  if (!session?.user || !canApprovePiEdit(session.user.roles)) {
    return errorResponse("FORBIDDEN", "You do not have permission for this action.", 403);
  }

  let companyId: string;
  try {
    companyId = requireApprovalCompany(session, request);
  } catch {
    return errorResponse("COMPANY_REQUIRED", "Select a company to continue.", 400);
  }

  const { id } = await context.params;
  const body = await request.json().catch(() => ({}));
  const parsed = approvePiCancelSchema.safeParse(body);
  if (!parsed.success) {
    return errorResponse("VALIDATION_ERROR", "Invalid request.", 400, parsed.error.flatten());
  }

  try {
    const pi = await approveProformaInvoiceEditByRequestId(prisma, {
      companyId,
      editRequestId: id,
      approvedById: session.user.id,
      remarks: parsed.data.remarks,
    });
    return NextResponse.json(pi);
  } catch (error) {
    const earlyInvoice = describeEarlyInvoiceError(error);
    if (earlyInvoice?.code.startsWith("EARLY_INVOICE_")) {
      return errorResponse(earlyInvoice.code, earlyInvoice.message, earlyInvoice.status);
    }
    if (error instanceof Error) {
      const editError = describePiEditError(error.message);
      if (editError) {
        return errorResponse(editError.code, editError.message, editError.status, editError.details);
      }
      if (error.message === "NOT_FOUND") {
        return errorResponse("NOT_FOUND", "PI edit request not found.", 404);
      }
      if (error.message === "NO_PENDING_EDIT") {
        return errorResponse("NO_PENDING_EDIT", "No pending PI edit request found.", 400);
      }
      if (error.message === "INVALID_STATUS") {
        return errorResponse(
          "INVALID_STATUS",
          "This PI can no longer be updated with the pending edit.",
          400,
        );
      }
    }
    throw error;
  }
}
