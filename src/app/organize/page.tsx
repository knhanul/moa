"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export default function OrganizePage() {
  const [tags, setTags] = useState<any[]>([]);
  const [categories, setCategories] = useState<any[]>([]);
  const [projects, setProjects] = useState<any[]>([]);
  const [tagName, setTagName] = useState("");
  const [catName, setCatName] = useState("");
  const [projName, setProjName] = useState("");

  const load = async () => {
    const [t, c, p] = await Promise.all([
      fetch("/api/tags").then((r) => r.json()),
      fetch("/api/categories").then((r) => r.json()),
      fetch("/api/projects").then((r) => r.json()),
    ]);
    setTags(t.tags || []);
    setCategories(c.categories || []);
    setProjects(p.projects || []);
  };
  useEffect(() => { load(); }, []);

  const add = async (url: string, body: object) => {
    await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    load();
  };

  return (
    <div className="min-h-screen p-6 max-w-3xl mx-auto space-y-8">
      <h1 className="text-2xl font-bold">정리</h1>
      <section>
        <h2 className="font-medium mb-2">태그</h2>
        <div className="flex gap-2 mb-2">
          <Input value={tagName} onChange={(e) => setTagName(e.target.value)} placeholder="태그" />
          <Button onClick={() => { add("/api/tags", { name: tagName }); setTagName(""); }}>추가</Button>
        </div>
        <div className="text-sm">{tags.map((t) => t.name).join(", ") || "없음"}</div>
      </section>
      <section>
        <h2 className="font-medium mb-2">카테고리</h2>
        <div className="flex gap-2 mb-2">
          <Input value={catName} onChange={(e) => setCatName(e.target.value)} />
          <Button onClick={() => { add("/api/categories", { name: catName }); setCatName(""); }}>추가</Button>
        </div>
        <div className="text-sm">{categories.map((c) => c.name).join(", ") || "없음"}</div>
      </section>
      <section>
        <h2 className="font-medium mb-2">프로젝트</h2>
        <div className="flex gap-2 mb-2">
          <Input value={projName} onChange={(e) => setProjName(e.target.value)} />
          <Button onClick={() => { add("/api/projects", { name: projName }); setProjName(""); }}>추가</Button>
        </div>
        <div className="text-sm">{projects.map((p) => p.name).join(", ") || "없음"}</div>
      </section>
    </div>
  );
}
