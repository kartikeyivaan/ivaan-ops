import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { mapProjectsCompanySessionError, requireProjectsCompany } from "@/lib/company-scope";
import { mapProjectDispatchError, projectDispatchErrorResponse } from "@/lib/project-dispatch-api";
import {
  canApproveSimpleProjectDelete,
  canManageSimpleProjectStatus,
} from "@/lib/project-permissions";
import { deleteSimpleProject } from "@/lib/simple-project-dispatch-service";
import { prisma } from "@/lib/prisma";

type RouteContext = { params: Promise<{ id: string }> };

/**
 * Soft-delete a project. Blocked while any dispatch is not cancelled.
 * A Dropped project is deleted only by a Super Admin (who is the approver).
 */
export async function DELETE(_request: Request, context: RouteContext) {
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

  const { id } = await context.params;
  const approverId = canApproveSimpleProjectDelete(session.user.roles) ? session.user.id : null;

  try {
    const project = await deleteSimpleProject(prisma, {
      companyId,
      projectId: id,
      performedById: session.user.id,
      approvedById: approverId,
    });
    return NextResponse.json(project);
  } catch (error) {
    const mapped = mapProjectDispatchError(error);
    if (mapped) return mapped;
    throw error;
  }
}
