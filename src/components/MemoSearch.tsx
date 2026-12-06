"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export default function MemoSearch() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [q, setQ] = useState(searchParams.get("q") || "");

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const params = new URLSearchParams();
    if (q.trim()) params.set("q", q.trim());
    router.push(`/memos?${params.toString()}`);
  };

  return (
    <form onSubmit={handleSubmit} className="mb-6 flex gap-2">
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="검색..." className="flex-1" />
      <Button type="submit">검색</Button>
    </form>
  );
}
