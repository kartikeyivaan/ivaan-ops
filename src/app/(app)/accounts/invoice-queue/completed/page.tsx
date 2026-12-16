import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { canManageInvoiceQueue } from "@/lib/accounts-permissions";
import { listEarlyInvoiceRequests } from "@/lib/early-invoice-service";
import { listInvoiceQueue } from "@/lib/invoice-handover-service";
import { prisma } from "@/lib/prisma";
import { requireActiveCompany } from "@/lib/session";
import { CompletedInvoicesList } from "@/components/accounts/completed-invoices-list";

export default async function CompletedInvoicesPage() {
  const session = await auth();
  if (!session?.user || !canManageInvoiceQueue(session.user.roles)) redirect("/dashboard");
  const companyId = requireActiveCompany(session);
  const [rows, early] = await Promise.all([
    listInvoiceQueue(prisma, companyId, { scope: "completed" }),
    listEarlyInvoiceRequests(prisma, companyId, "INVOICED"),
  ]);
  return (
    <CompletedInvoicesList
      rows={JSON.parse(JSON.stringify(rows))}
      awaitingDispatch={JSON.parse(JSON.stringify(early))}
    />
  );
}
