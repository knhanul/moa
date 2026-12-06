import { getCurrentUser } from "@/lib/auth";
import { redirect } from "next/navigation";

export default async function SettingsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return (
    <div className="min-h-screen p-6 max-w-2xl mx-auto">
      <h1 className="text-2xl font-bold mb-6">설정</h1>
      <div className="border rounded-lg p-4">
        <div className="font-medium">계정</div>
        <div className="text-sm text-muted-foreground">{user.email}</div>
      </div>
    </div>
  );
}
