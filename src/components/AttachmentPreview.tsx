"use client";
import { useEffect, useState } from "react";

export default function AttachmentPreview({ storageKey, mime, originalName }: { storageKey: string; mime?: string; originalName?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(`/api/attachments/signed-url?key=${encodeURIComponent(storageKey)}`);
  }, [storageKey]);
  if (!url) return null;
  if (mime?.startsWith("image/")) {
    return <a href={url} target="_blank" rel="noopener noreferrer" className="block mt-2"><img src={url} alt={originalName || "첨부"} className="max-h-40 rounded border object-contain" /></a>;
  }
  return <a href={url} target="_blank" rel="noopener noreferrer" className="inline-block mt-2 text-xs text-blue-600 underline">{originalName || "파일"}</a>;
}
