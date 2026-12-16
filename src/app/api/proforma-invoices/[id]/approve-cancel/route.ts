import { NextResponse } from "next/server";
import { describeEarlyInvoiceError } from "@/lib/early-invoice-errors";
import { auth } from "@/lib/auth";
import { canApprovePiCancel } from "@/lib/pi-permissions";
import { approvePiCancel } from "@/lib/pi-service";
import { prisma } from "@/lib/prisma";
import { approvePiCancelSchema } from "@/lib/validations";
import { requireApprovalCompany } from "@/lib/session";

function errorResponse(code: string, message: string, status: number, details?: unknown) {
  return NextResponse.json({ code, message, details }, { status });
}

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  const session = await auth();
  if (!session?.user || !canApprovePiCancel(session.user.roles)) {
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
    const pi = await approvePiCancel(prisma, {
      companyId,
      piId: id,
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
      if (error.message === "NOT_FOUND") {
        return errorResponse("NOT_FOUND", "Proforma invoice not found.", 404);
      }
      if (error.message === "INVALID_STATUS") {
        return errorResponse("INVALID_STATUS", "PI is not pending cancellation.", 400);
      }
      if (error.message === "HAS_ACTIVE_DISPATCH") {
        return errorResponse(
          "HAS_ACTIVE_DISPATCH",
          "Cancel related delivery challans before approving PI cancellation.",
          400,
        );
      }
    }
    throw error;
  }
}
