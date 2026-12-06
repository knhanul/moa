"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";

export default function TelegramConnect() {
  const [link, setLink] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const handleConnect = async () => {
    setLoading(true);
    const res = await fetch("/api/telegram/connect", { method: "POST" });
    const data = await res.json();
    if (data.deepLink) setLink(data.deepLink);
    setLoading(false);
  };
  return (
    <div className="border rounded-lg p-4">
      <div className="font-medium mb-2">Telegram 연결</div>
      <Button onClick={handleConnect} disabled={loading} size="sm">{loading ? "..." : "연결 링크 만들기"}</Button>
      {link && <a href={link} className="block mt-2 text-sm text-blue-600 underline break-all" target="_blank" rel="noreferrer">{link}</a>}
    </div>
  );
}
