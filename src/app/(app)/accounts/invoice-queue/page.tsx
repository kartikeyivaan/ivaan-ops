import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { canManageInvoiceQueue } from "@/lib/accounts-permissions";
import { listEarlyInvoiceRequests } from "@/lib/early-invoice-service";
import { listInvoiceQueue } from "@/lib/invoice-handover-service";
import { prisma } from "@/lib/prisma";
import { requireActiveCompany } from "@/lib/session";
import { InvoiceQueue } from "@/components/accounts/invoice-queue";

export default async function InvoiceQueuePage() {
  const session = await auth();
  if (!session?.user || !canManageInvoiceQueue(session.user.roles)) redirect("/dashboard");
  const companyId = requireActiveCompany(session);
  const [rows, early] = await Promise.all([
    listInvoiceQueue(prisma, companyId, { scope: "pending" }),
    listEarlyInvoiceRequests(prisma, companyId, "REQUESTED"),
  ]);
  return (
    <InvoiceQueue
      rows={JSON.parse(JSON.stringify(rows))}
      earlyRows={JSON.parse(JSON.stringify(early))}
    />
  );
}
