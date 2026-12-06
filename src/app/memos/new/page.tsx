"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export default function NewMemoPage() {
  const [text, setText] = useState("");
  const [intent, setIntent] = useState("");
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    const res = await fetch("/api/memos", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, intent }),
    });
    if (res.ok) { router.push("/memos"); router.refresh(); }
    else alert("저장 실패");
    setLoading(false);
  };

  return (
    <div className="min-h-screen p-6 max-w-2xl mx-auto">
      <h1 className="text-2xl font-bold mb-6">빠른 메모</h1>
      <form onSubmit={handleSubmit} className="space-y-4">
        <textarea value={text} onChange={(e) => setText(e.target.value)} className="w-full border rounded-md px-3 py-2 min-h-[200px]" placeholder="내용" />
        <Input value={intent} onChange={(e) => setIntent(e.target.value)} placeholder="저장 이유 (선택)" />
        <div className="flex gap-3">
          <Button type="submit" disabled={loading}>{loading ? "..." : "저장"}</Button>
          <Button type="button" variant="outline" onClick={() => router.back()}>취소</Button>
        </div>
      </form>
    </div>
  );
}
