"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export default function NewMemoPage() {
  const [text, setText] = useState("");
  const [intent, setIntent] = useState("");
  const [files, setFiles] = useState<FileList | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError("");
    const formData = new FormData();
    formData.append("text", text);
    formData.append("intent", intent);
    if (files) for (let i = 0; i < files.length; i++) formData.append("files", files[i]);
    const res = await fetch("/api/memos", { method: "POST", body: formData });
    if (res.ok) { router.push("/memos"); router.refresh(); }
    else {
      const data = await res.json().catch(() => ({}));
      setError(data.error || "저장에 실패했습니다.");
    }
    setLoading(false);
  };

  return (
    <div className="min-h-screen p-6 max-w-2xl mx-auto">
      <h1 className="text-2xl font-bold mb-2">빠른 메모</h1>
      <p className="text-sm text-muted-foreground mb-6">누니 모아 — 모아두세요. 정리는 누니가 할게요.</p>
      <form onSubmit={handleSubmit} className="space-y-4">
        <textarea value={text} onChange={(e) => setText(e.target.value)} className="w-full border rounded-md px-3 py-2 min-h-[180px]" placeholder="내용" />
        <Input value={intent} onChange={(e) => setIntent(e.target.value)} placeholder="저장 이유 (선택)" />
        <input type="file" multiple accept="image/*,.pdf,.txt" onChange={(e) => setFiles(e.target.files)} />
        {error && <p className="text-sm text-destructive">{error}</p>}
        <Button type="submit" disabled={loading}>{loading ? "저장 중..." : "저장"}</Button>
      </form>
    </div>
  );
}
