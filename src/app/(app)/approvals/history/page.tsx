import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { canAccessApprovalsInbox, canApproveAnyWorkflow } from "@/lib/approvals-permissions";
import { listApprovalHistory } from "@/lib/approvals-service";
import { ApprovalsHistoryList } from "@/components/approvals/approvals-history-list";
import { resolveDashboardCompanyIds } from "@/lib/company-scope";
import { isAttendanceReportingManager } from "@/lib/attendance-approvals";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export default async function ApprovalsHistoryPage() {
  const session = await auth();
  if (!session?.user) {
    redirect("/dashboard");
  }
  const isAttendanceManager = await isAttendanceReportingManager(prisma, session.user.id);
  if (!canAccessApprovalsInbox(session.user.roles, { isAttendanceManager })) {
    redirect("/dashboard");
  }

  // Attendance items are company-independent, so an attendance-only user needs no active company.
  const companyIds = resolveDashboardCompanyIds(session);
  if (companyIds.length === 0 && canApproveAnyWorkflow(session.user.roles)) {
    redirect("/select-company");
  }

  const items = await listApprovalHistory(prisma, companyIds, session.user.roles);

  return <ApprovalsHistoryList items={JSON.parse(JSON.stringify(items))} />;
}
