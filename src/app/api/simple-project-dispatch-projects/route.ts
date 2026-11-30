import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { mapProjectsCompanySessionError, requireProjectsCompany } from "@/lib/company-scope";
import { mapProjectDispatchError, projectDispatchErrorResponse } from "@/lib/project-dispatch-api";
import { canPrepareSimpleProjectDispatch } from "@/lib/project-permissions";
import { listActiveProjectsForDispatch } from "@/lib/simple-project-dispatch-service";
import { prisma } from "@/lib/prisma";

/** Project picker for Project Dispatch. Returns Active projects only. */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user || !canPrepareSimpleProjectDispatch(session.user.roles)) {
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

  const q = new URL(request.url).searchParams.get("q") ?? undefined;

  try {
    const projects = await listActiveProjectsForDispatch(prisma, companyId, q);
    return NextResponse.json({ projects });
  } catch (error) {
    const mapped = mapProjectDispatchError(error);
    if (mapped) return mapped;
    throw error;
  }
}
