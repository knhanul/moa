"use client";
import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function ShareResultPage() {
  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="text-center">
        <div className="text-4xl mb-4">✅</div>
        <h1 className="text-xl font-bold mb-2">저장 완료</h1>
        <p className="text-muted-foreground mb-6">메모가 저장되었습니다.</p>
        <Button asChild><Link href="/memos">메모 보기</Link></Button>
      </div>
    </div>
  );
}
