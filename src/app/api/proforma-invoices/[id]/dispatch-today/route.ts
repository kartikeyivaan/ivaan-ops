import { NextResponse } from "next/server";
import { describeEarlyInvoiceError } from "@/lib/early-invoice-errors";
import { auth } from "@/lib/auth";
import { canMarkDispatchToday } from "@/lib/pi-permissions";
import { markDispatchToday } from "@/lib/pi-service";
import { prisma } from "@/lib/prisma";
import { markDispatchTodaySchema } from "@/lib/validations";
import { requireActiveCompany } from "@/lib/session";

function errorResponse(code: string, message: string, status: number, details?: unknown) {
  return NextResponse.json({ code, message, details }, { status });
}

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  const session = await auth();
  if (!session?.user || !canMarkDispatchToday(session.user.roles)) {
    return errorResponse("FORBIDDEN", "You do not have permission for this action.", 403);
  }

  let companyId: string;
  try {
    companyId = requireActiveCompany(session);
  } catch {
    return errorResponse("COMPANY_REQUIRED", "Select a company to continue.", 400);
  }

  const { id } = await context.params;
  const body = await request.json().catch(() => ({}));
  const parsed = markDispatchTodaySchema.safeParse(body);
  if (!parsed.success) {
    return errorResponse(
      "VALIDATION_ERROR",
      "Invalid dispatch today data.",
      400,
      parsed.error.flatten(),
    );
  }

  try {
    const pi = await markDispatchToday(prisma, {
      companyId,
      piId: id,
      markedById: session.user.id,
      confirmEarly: parsed.data.confirmEarly,
      confirmCrossCompany: parsed.data.confirmCrossCompany,
      fromCompanyId: parsed.data.fromCompanyId,
      draft: {
        vehicleNo: parsed.data.vehicleNo,
        driverName: parsed.data.driverName,
        receiverName: parsed.data.receiverName,
        receiverMobile: parsed.data.receiverMobile,
        notes: parsed.data.notes,
      },
      plannedLines: parsed.data.lines,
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
      if (error.message === "NOT_READY_FOR_DISPATCH") {
        return errorResponse(
          "NOT_READY_FOR_DISPATCH",
          "PI must be booked and fully paid (or have approved credit) before dispatch today.",
          400,
        );
      }
      if (error.message === "DISPATCH_TODAY_QTY_REQUIRED") {
        return errorResponse(
          "DISPATCH_TODAY_QTY_REQUIRED",
          "Enter dispatch quantity on at least one line.",
          400,
        );
      }
      if (error.message === "INVALID_PLANNED_QTY" || error.message === "INVALID_PLANNED_LINE") {
        return errorResponse(
          "INVALID_PLANNED_QTY",
          "Dispatch quantity must be between 0 and the remaining booked quantity for each line.",
          400,
        );
      }
      if (error.message === "CUSTOMER_CREDIT_OVERDUE") {
        return errorResponse(
          "CUSTOMER_CREDIT_OVERDUE",
          "This firm has overdue credit. Clear outstanding dues before dispatch.",
          400,
        );
      }
      if (error.message === "DISPATCH_TODAY_ALREADY_REQUESTED") {
        return errorResponse(
          "DISPATCH_TODAY_ALREADY_REQUESTED",
          "Dispatch today is already pending approval.",
          400,
        );
      }
      if (error.message === "STOCK_UNAVAILABLE") {
        return errorResponse(
          "STOCK_UNAVAILABLE",
          "Stock is not available in any company for the remaining PI quantity.",
          400,
        );
      }
      if (error.message === "SHORTFALL_SOURCE_REQUIRED") {
        return errorResponse(
          "SHORTFALL_SOURCE_REQUIRED",
          "PI company stock is short. Select a source company to transfer the shortfall.",
          409,
        );
      }
      if (error.message === "SOURCE_INSUFFICIENT_STOCK") {
        return errorResponse(
          "SOURCE_INSUFFICIENT_STOCK",
          "Selected company does not have enough available stock for the shortfall.",
          400,
        );
      }
      if (error.message === "CROSS_COMPANY_CONFIRMATION_REQUIRED") {
        return errorResponse(
          "CROSS_COMPANY_CONFIRMATION_REQUIRED",
          "Confirm cross-company shortfall transfer to continue.",
          409,
        );
      }
      if (error.message.startsWith("DISPATCH_TODAY_CONFIRMATION_REQUIRED|")) {
        const payload = error.message.slice("DISPATCH_TODAY_CONFIRMATION_REQUIRED|".length);
        let details: {
          needsEarly?: boolean;
          daysUntil?: number;
          committedDate?: string | null;
          needsCrossCompany?: boolean;
          fromCompanyCode?: string | null;
          message?: string;
        } = {};
        try {
          details = JSON.parse(payload) as typeof details;
        } catch {
          details = {};
        }
        return errorResponse(
          "DISPATCH_TODAY_CONFIRMATION_REQUIRED",
          details.message ??
            "Confirm early dispatch and/or stock transfer to continue.",
          409,
          details,
        );
      }
      if (error.message.startsWith("EARLY_DISPATCH_CONFIRMATION_REQUIRED|")) {
        const [, daysUntil, committedDate] = error.message.split("|");
        return errorResponse(
          "EARLY_DISPATCH_CONFIRMATION_REQUIRED",
          `Committed delivery date is after ${daysUntil} day(s). Confirm to continue.`,
          409,
          { daysUntil: Number(daysUntil), committedDate },
        );
      }
    }
    throw error;
  }
}
