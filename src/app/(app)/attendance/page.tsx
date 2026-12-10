import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { PunchPanel } from "@/components/attendance/punch-panel";

export default async function AttendancePage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  return <PunchPanel />;
}
