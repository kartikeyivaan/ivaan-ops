import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { mapProjectsCompanySessionError, requireProjectsCompany } from "@/lib/company-scope";
import { mapProjectDispatchError, projectDispatchErrorResponse } from "@/lib/project-dispatch-api";
import { canManageSimpleProjectStatus } from "@/lib/project-permissions";
import { setSimpleProjectStatus } from "@/lib/simple-project-dispatch-service";
import { prisma } from "@/lib/prisma";

type RouteContext = { params: Promise<{ id: string }> };

const bodySchema = z.object({ target: z.enum(["ACTIVE", "COMPLETE", "DROPPED"]) });

/** Switch a project between Active, Complete and Dropped. Reversible. */
export async function POST(request: Request, context: RouteContext) {
  const session = await auth();
  if (!session?.user || !canManageSimpleProjectStatus(session.user.roles)) {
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
    return projectDispatchErrorResponse("INVALID_INPUT", "Target must be ACTIVE, COMPLETE or DROPPED.", 400);
  }

  const { id } = await context.params;

  try {
    const project = await setSimpleProjectStatus(prisma, {
      companyId,
      projectId: id,
      performedById: session.user.id,
      target: parsed.data.target,
    });
    return NextResponse.json(project);
  } catch (error) {
    const mapped = mapProjectDispatchError(error);
    if (mapped) return mapped;
    throw error;
  }
}
