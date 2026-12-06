import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import Workspace from "@/components/Workspace";

export default async function Home() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return <Workspace name={user.display_name || user.email} />;
}
