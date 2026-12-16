import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { canManageInvoiceQueue } from "@/lib/accounts-permissions";
import { describeEarlyInvoiceError } from "@/lib/early-invoice-errors";
import { resolveEarlyInvoiceCorrection } from "@/lib/early-invoice-service";
import { getInvoiceHandoverDetail } from "@/lib/invoice-handover-service";
import { prisma } from "@/lib/prisma";
import { requireActiveCompany } from "@/lib/session";

type RouteContext = { params: Promise<{ id: string }> };

function error(message: string, status: number) {
  return NextResponse.json({ message }, { status });
}

export async function GET(_request: Request, context: RouteContext) {
  const session = await auth();
  if (!session?.user || !canManageInvoiceQueue(session.user.roles)) {
    return error("Forbidden.", 403);
  }

  let companyId: string;
  try {
    companyId = requireActiveCompany(session);
  } catch {
    return error("Select a company to continue.", 400);
  }

  const { id } = await context.params;
  const detail = await getInvoiceHandoverDetail(prisma, companyId, id);
  if (!detail) return error("Handover not found.", 404);
  return NextResponse.json(detail);
}

const resolveSchema = z.object({ action: z.enum(["KEEP_OPEN", "CANCEL"]) });

/** Resolve a short-dispatch correction without entering a revised invoice number. */
export async function POST(request: Request, context: RouteContext) {
  const session = await auth();
  if (!session?.user || !canManageInvoiceQueue(session.user.roles)) {
    return error("Forbidden.", 403);
  }

  let companyId: string;
  try {
    companyId = requireActiveCompany(session);
  } catch {
    return error("Select a company to continue.", 400);
  }

  const { id } = await context.params;
  const parsed = resolveSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return error("Invalid action.", 400);

  try {
    return NextResponse.json(
      await resolveEarlyInvoiceCorrection(prisma, {
        companyId,
        handoverId: id,
        action: parsed.data.action,
        resolvedById: session.user.id,
      }),
    );
  } catch (cause) {
    const known = describeEarlyInvoiceError(cause);
    if (known) return error(known.message, known.status);
    throw cause;
  }
}
