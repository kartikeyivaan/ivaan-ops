import { NextResponse } from "next/server";
import { z } from "zod";
import { canManageInvoiceQueue } from "@/lib/accounts-permissions";
import { auth } from "@/lib/auth";
import { describeEarlyInvoiceError } from "@/lib/early-invoice-errors";
import {
  cancelEarlyInvoice,
  getEarlyInvoiceDetail,
  recordEarlyInvoice,
  rejectEarlyInvoice,
} from "@/lib/early-invoice-service";
import { prisma } from "@/lib/prisma";
import { requireActiveCompany } from "@/lib/session";

type RouteContext = { params: Promise<{ id: string }> };

const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("record"),
    invoiceNumber: z.string().trim().min(1),
    invoiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  }),
  z.object({ action: z.literal("reject"), reason: z.string().trim().min(3).max(500) }),
  z.object({ action: z.literal("cancel"), reason: z.string().trim().min(3).max(500) }),
]);

function error(message: string, status: number) {
  return NextResponse.json({ message }, { status });
}

async function authorize() {
  const session = await auth();
  if (!session?.user || !canManageInvoiceQueue(session.user.roles)) return null;
  try {
    return { userId: session.user.id, companyId: requireActiveCompany(session) };
  } catch {
    return null;
  }
}

export async function GET(_request: Request, context: RouteContext) {
  const actor = await authorize();
  if (!actor) return error("Forbidden.", 403);
  const { id } = await context.params;
  const detail = await getEarlyInvoiceDetail(prisma, actor.companyId, id);
  if (!detail) return error("Early invoice request not found.", 404);
  return NextResponse.json(detail);
}

export async function POST(request: Request, context: RouteContext) {
  const actor = await authorize();
  if (!actor) return error("Forbidden.", 403);
  const { id } = await context.params;
  const parsed = actionSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return error("Enter the invoice number and date, or a reason of at least 3 characters.", 400);
  }
  const base = { companyId: actor.companyId, requestId: id };

  try {
    const data = parsed.data;
    const result =
      data.action === "record"
        ? await recordEarlyInvoice(prisma, {
            ...base,
            invoiceNumber: data.invoiceNumber,
            invoiceDate: new Date(data.invoiceDate),
            recordedById: actor.userId,
          })
        : data.action === "reject"
          ? await rejectEarlyInvoice(prisma, { ...base, reason: data.reason, rejectedById: actor.userId })
          : await cancelEarlyInvoice(prisma, { ...base, reason: data.reason, cancelledById: actor.userId });
    return NextResponse.json(result);
  } catch (cause) {
    const known = describeEarlyInvoiceError(cause);
    if (known) return error(known.message, known.status);
    throw cause;
  }
}
