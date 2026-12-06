import { getCurrentUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { redirect } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import MemoSearch from "@/components/MemoSearch";

export default async function MemosPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const { q: rawQ } = await searchParams;
  const q = rawQ?.trim();
  let sql = "SELECT * FROM memos WHERE user_id = $1 AND deleted_at IS NULL";
  const params: any[] = [user.id];
  if (q) {
    sql += " AND (original_text ILIKE $2 OR user_intent ILIKE $2)";
    params.push(`%${q}%`);
  }
  sql += " ORDER BY created_at DESC LIMIT 100";
  const memos = await query(sql, params);

  return (
    <div className="min-h-screen p-6">
      <header className="flex justify-between items-center mb-6">
        <h1 className="text-2xl font-bold">Moa</h1>
        <form action="/auth/signout" method="post"><Button type="submit" variant="ghost" size="sm">로그아웃</Button></form>
      </header>
      <Button asChild className="mb-4"><Link href="/memos/new">+ 빠른 메모</Link></Button>
      <MemoSearch />
      <div className="space-y-3">
        {memos.length ? memos.map((m: any) => (
          <div key={m.id} className="border rounded-lg p-4">
            <div className="text-sm text-muted-foreground">{new Date(m.created_at).toLocaleString("ko-KR")}</div>
            <div className="whitespace-pre-wrap">{m.original_text || "(내용 없음)"}</div>
          </div>
        )) : <p className="text-muted-foreground">메모가 없습니다.</p>}
      </div>
    </div>
  );
}
