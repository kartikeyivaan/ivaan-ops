import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { canShowQrDisplay } from "@/lib/attendance-permissions";
import { QrDisplay } from "@/components/attendance/qr-display";

export const dynamic = "force-dynamic";

export default async function QrDisplayPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  if (!canShowQrDisplay(session.user.roles ?? [])) redirect("/attendance");
  return <QrDisplay />;
}
