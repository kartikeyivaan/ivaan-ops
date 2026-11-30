import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { mapProjectsCompanySessionError, requireProjectsCompany } from "@/lib/company-scope";
import { mapProjectDispatchError, projectDispatchErrorResponse } from "@/lib/project-dispatch-api";
import { canCancelSimpleProjectDispatch } from "@/lib/project-permissions";
import { requestSimpleProjectDispatchCancel } from "@/lib/simple-project-dispatch-service";
import { prisma } from "@/lib/prisma";

export const maxDuration = 60;

type RouteContext = { params: Promise<{ id: string }> };

const bodySchema = z.object({ reason: z.string().trim().min(1, "CANCEL_REASON_REQUIRED") });

/** Request cancel of a confirmed Project Dispatch. Super Admin approves via decide-cancel. */
export async function POST(request: Request, context: RouteContext) {
  const session = await auth();
  if (!session?.user || !canCancelSimpleProjectDispatch(session.user.roles)) {
    return projectDispatchErrorResponse("FORBIDDEN", "You do not have permission for this action.", 403);
  }

  let companyId: string;
  try {
    companyId = requireProjectsCompany(session);
  } catch (error) {
    const mapped = mapProjectsCompanySessionError(error);
    if (mapped) return projectDispatchErrorResponse(mapped.code, mapped.message, mapped.status);
    throw error;
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return projectDispatchErrorResponse("CANCEL_REASON_REQUIRED", "A reason is required to request cancel.", 400);
  }

  const { id } = await context.params;

  try {
    const dispatch = await requestSimpleProjectDispatchCancel(prisma, {
      companyId,
      dispatchId: id,
      performedById: session.user.id,
      reason: parsed.data.reason,
    });
    return NextResponse.json(dispatch);
  } catch (error) {
    const mapped = mapProjectDispatchError(error);
    if (mapped) return mapped;
    throw error;
  }
}
