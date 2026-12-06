"use client";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Suspense } from "react";

function ShareResult() {
  const searchParams = useSearchParams();
  const ok = searchParams.get("ok") === "1";
  const error = searchParams.get("error");
  const memoId = searchParams.get("memoId");
  const files = searchParams.get("files");

  if (ok && memoId) {
    return (
      <div className="text-center max-w-sm">
        <div className="text-5xl mb-4">✅</div>
        <h1 className="text-xl font-bold mb-2">저장되었습니다</h1>
        <p className="text-muted-foreground mb-4">누니 모아에 메모가 저장되었습니다.</p>
        {files && Number(files) > 0 && <p className="text-sm text-muted-foreground mb-4">첨부 {files}개</p>}
        <Button asChild><Link href="/memos">메모 보기</Link></Button>
      </div>
    );
  }

  const messages: Record<string, string> = {
    login: "로그인이 필요합니다. 웹에서 로그인한 후 다시 공유해 주세요.",
    empty: "저장할 내용이 없습니다.",
    server: "서버 저장에 실패했습니다.",
  };

  return (
    <div className="text-center max-w-sm">
      <div className="text-5xl mb-4">⚠️</div>
      <h1 className="text-xl font-bold mb-2">저장 실패</h1>
      <p className="text-muted-foreground mb-6">{messages[error || ""] || "오류가 발생했습니다."}</p>
      <Button variant="outline" asChild><Link href="/login">로그인</Link></Button>
    </div>
  );
}

export default function SharePage() {
  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <Suspense fallback={<p>처리 중...</p>}>
        <ShareResult />
      </Suspense>
    </div>
  );
}
