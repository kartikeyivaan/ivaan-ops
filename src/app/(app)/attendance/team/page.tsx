import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { TeamHub } from "@/components/attendance/team/team-hub";

export default async function AttendanceTeamPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  return <TeamHub />;
}
