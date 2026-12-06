import Link from "next/link";
import { Button } from "@/components/ui/button";
export default function Home() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center p-8">
      <h1 className="text-4xl font-bold mb-2">누니 모아</h1>
      <p className="text-lg text-muted-foreground mb-1">NUNI MOA</p>
      <p className="text-muted-foreground mb-8">모아두세요. 정리는 누니가 할게요.</p>
      <div className="flex gap-4">
        <Button asChild><Link href="/memos">메모 보기</Link></Button>
        <Button variant="outline" asChild><Link href="/login">로그인</Link></Button>
      </div>
    </main>
  );
}
