import { Suspense } from "react";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { RequestsHub } from "@/components/attendance/requests/requests-hub";

export default async function AttendanceRequestsPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; kind?: string }>;
}) {
  const session = await auth();
  if (!session?.user) redirect("/login");
  const sp = await searchParams;
  const date = sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) ? sp.date : null;
  return (
    <Suspense fallback={<p className="text-sm text-slate-500">Loading...</p>}>
      <RequestsHub key={`${date}-${sp.kind}`} initialDate={date} initialKind={sp.kind === "leave" ? "leave" : "correction"} />
    </Suspense>
  );
}
