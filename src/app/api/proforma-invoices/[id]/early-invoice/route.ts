import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { describeEarlyInvoiceError } from "@/lib/early-invoice-errors";
import { requestEarlyInvoice } from "@/lib/early-invoice-service";
import { canMarkDispatchToday } from "@/lib/pi-permissions";
import { prisma } from "@/lib/prisma";
import { requireActiveCompany } from "@/lib/session";

type RouteContext = { params: Promise<{ id: string }> };

const schema = z.object({ vehicleNo: z.string().trim().max(100) });

function errorResponse(code: string, message: string, status: number) {
  return NextResponse.json({ code, message }, { status });
}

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
  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return errorResponse("VALIDATION_ERROR", "Invalid vehicle number.", 400);

  try {
    return NextResponse.json(
      await requestEarlyInvoice(prisma, {
        companyId,
        piId: id,
        requestedById: session.user.id,
        vehicleNo: parsed.data.vehicleNo,
      }),
    );
  } catch (error) {
    if (error instanceof Error && error.message === "NOT_FOUND") {
      return errorResponse("NOT_FOUND", "Proforma invoice not found.", 404);
    }
    const known = describeEarlyInvoiceError(error);
    if (known) return errorResponse(known.code, known.message, known.status);
    throw error;
  }
}
