"use client";

import { useCallback, useEffect, useState } from "react";

type MemoListItem = {
  id: string;
  original_text: string | null;
  user_intent: string | null;
  display_title: string | null;
  source: string | null;
  review_state: string | null;
  ai_title: string | null;
  ai_summary: string | null;
  created_at: string;
  attachment_count: number;
  tags: string[];
};

type MemoDetail = MemoListItem & {
  intent_guess: string | null;
  intent_basis: string | null;
  intent_status: string | null;
  ai_purposes: string | null;
  suggested_tags: string[] | null;
  category_suggestion: string | null;
  category_id: string | null;
  project_id: string | null;
  utilization_state: string | null;
  user_purposes: string | null;
  deleted_at: string | null;
  job_status: string | null;
  source_url: string | null;
};

type Named = { id: string; name: string };
type View = "all" | "review" | "trash" | "briefing" | "organize" | "settings";

const PURPOSES = [
  ["idea", "아이디어"],
  ["reference", "참고자료"],
  ["task", "할 일"],
  ["purchase", "구매 예정"],
  ["plan", "계획"],
  ["study", "학습"],
  ["keep", "보관"],
  ["unclear", "불명확"],
] as const;

const TOPICS = ["업무", "프로그램 개발", "AI·IT", "생활", "건강", "여행·맛집", "금융·경제", "기타"];

function titleOf(m: { display_title?: string | null; ai_title?: string | null; original_text?: string | null }) {
  const line = (m.original_text || "").split("\n").find((l) => l.trim()) || "";
  return m.display_title || m.ai_title || line.slice(0, 72) || "첨부만 있는 메모";
}

function when(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(d);
}

export default function Workspace({ name }: { name: string }) {
  const [view, setView] = useState<View>("all");
  const [q, setQ] = useState("");
  const [source, setSource] = useState("");
  const [purpose, setPurpose] = useState("");
  const [items, setItems] = useState<MemoListItem[]>([]);
  const [detail, setDetail] = useState<MemoDetail | null>(null);
  const [tags, setTags] = useState<Named[]>([]);
  const [categories, setCategories] = useState<Named[]>([]);
  const [projects, setProjects] = useState<Named[]>([]);
  const [error, setError] = useState("");
  const [compose, setCompose] = useState(false);
  const [brief, setBrief] = useState<{ total: number; needsReview: number; week: number; unusedIdeas: number; recent: { id: string; title: string }[] } | null>(null);
  const [briefText, setBriefText] = useState<string | null>(null);
  const [auto, setAuto] = useState(true);

  const loadList = useCallback(async () => {
    const params = new URLSearchParams();
    if (view === "review" || view === "trash") params.set("view", view);
    if (q) params.set("q", q);
    if (source) params.set("source", source);
    if (purpose) params.set("purpose", purpose);
    const res = await fetch(`/api/memos?${params}`);
    if (!res.ok) throw new Error("목록을 불러오지 못했습니다.");
    const data = await res.json();
    setItems(data.memos || []);
  }, [view, q, source, purpose]);

  const loadTax = useCallback(async () => {
    const res = await fetch("/api/taxonomy");
    if (!res.ok) return;
    const data = await res.json();
    setTags(data.tags || []);
    setCategories(data.categories || []);
    setProjects(data.projects || []);
  }, []);

  useEffect(() => {
    if (view === "briefing" || view === "organize" || view === "settings") return;
    loadList().catch((e: Error) => setError(e.message));
  }, [loadList, view]);

  useEffect(() => {
    loadTax().catch(() => {});
    fetch("/api/settings").then((r) => r.json()).then((d) => {
      if (typeof d.autoAnalyze === "boolean") setAuto(d.autoAnalyze);
      setBriefText(d.briefingText || null);
    }).catch(() => {});
  }, [loadTax]);

  useEffect(() => {
    if (view !== "briefing") return;
    fetch("/api/ai/briefing").then((r) => r.json()).then(setBrief).catch((e: Error) => setError(e.message));
  }, [view]);

  async function openMemo(id: string) {
    const res = await fetch(`/api/memos?id=${id}`);
    const data = await res.json();
    if (!res.ok) { setError(data.error || "메모를 열지 못했습니다."); return; }
    setDetail(data.memo);
  }

  const listMode = view === "all" || view === "review" || view === "trash";

  return (
    <div className="min-h-screen bg-[#f3f0e8] text-[#1c1b19]">
      <div className="mx-auto grid min-h-screen max-w-6xl md:grid-cols-[220px_minmax(0,1fr)]">
        <aside className="hidden border-r border-[#e3ddd2] px-4 py-6 md:flex md:flex-col">
          <p className="font-serif text-2xl">누니 모아</p>
          <p className="mt-1 text-xs text-[#6e685f]">모아두세요. 정리는 누니가 할게요.</p>
          <nav className="mt-6 flex flex-col gap-1">
            {([
              ["all", "전체 메모"],
              ["review", "검토 필요"],
              ["briefing", "브리핑"],
              ["organize", "주제 · 태그"],
              ["trash", "휴지통"],
              ["settings", "설정"],
            ] as const).map(([id, label]) => (
              <button key={id} type="button" onClick={() => { setView(id); setDetail(null); }} className={`h-11 rounded-lg px-3 text-left text-sm ${view === id ? "bg-[#1c1b19] text-[#faf8f3]" : "hover:bg-[#ebe6dc]"}`}>{label}</button>
            ))}
          </nav>
          <form action="/auth/signout" method="post" className="mt-auto">
            <p className="mb-2 truncate text-sm">{name}</p>
            <button className="text-sm underline" type="submit">로그아웃</button>
          </form>
        </aside>
        <div className="min-w-0">
          <header className="flex items-center justify-between border-b border-[#e3ddd2] px-4 py-3 md:hidden">
            <p className="font-serif text-lg">누니 모아</p>
            <button type="button" className="h-11 rounded-lg bg-[#1c1b19] px-3 text-sm text-[#faf8f3]" onClick={() => setCompose(true)}>저장</button>
          </header>
          <div className="flex gap-2 overflow-x-auto px-3 py-2 md:hidden">
            {(["all", "review", "briefing", "organize", "trash", "settings"] as View[]).map((id) => (
              <button key={id} type="button" onClick={() => { setView(id); setDetail(null); }} className={`h-9 shrink-0 rounded-full px-3 text-xs ${view === id ? "bg-[#1c1b19] text-[#faf8f3]" : "bg-[#ebe6dc]"}`}>
                {{ all: "메모", review: "검토", briefing: "브리핑", organize: "정리", trash: "휴지통", settings: "설정" }[id]}
              </button>
            ))}
          </div>
          {error ? <p className="mx-4 mt-3 rounded-lg border border-[#e3ddd2] bg-white px-3 py-2 text-sm text-[#8a5a12]">{error}</p> : null}
          {listMode ? (
            <div className="md:grid md:grid-cols-[minmax(0,1fr)_minmax(280px,380px)]">
              <section className="px-4 py-4">
                <div className="mb-4 hidden items-end justify-between md:flex">
                  <div>
                    <h1 className="font-serif text-3xl">{view === "review" ? "검토가 필요한 메모" : view === "trash" ? "휴지통" : "전체 메모"}</h1>
                    <p className="mt-1 text-sm text-[#6e685f]">저장은 지금, 제목은 나중에요.</p>
                  </div>
                  <button type="button" className="h-11 rounded-lg bg-[#1c1b19] px-4 text-sm text-[#faf8f3]" onClick={() => setCompose(true)}>빠른 저장</button>
                </div>
                <div className="mb-3 flex flex-col gap-2 sm:flex-row">
                  <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="원문, 요약, 태그" className="h-11 flex-1 rounded-lg border border-[#e3ddd2] bg-[#faf8f3] px-3 text-sm" />
                  <select value={source} onChange={(e) => setSource(e.target.value)} className="h-11 rounded-lg border border-[#e3ddd2] bg-[#faf8f3] px-3 text-sm" aria-label="출처">
                    <option value="">모든 출처</option>
                    <option value="web">직접 입력</option>
                    <option value="share">공유</option>
                    <option value="telegram">텔레그램</option>
                  </select>
                  <select value={purpose} onChange={(e) => setPurpose(e.target.value)} className="h-11 rounded-lg border border-[#e3ddd2] bg-[#faf8f3] px-3 text-sm" aria-label="목적">
                    <option value="">모든 목적</option>
                    {PURPOSES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                  </select>
                </div>
                {items.length === 0 ? (
                  <div className="rounded-3xl border border-dashed border-[#e3ddd2] px-5 py-10">
                    <p className="font-serif text-2xl">{view === "trash" ? "비워 둔 휴지통" : view === "review" ? "검토할 메모가 없습니다" : "아직 모아 둔 것이 없습니다"}</p>
                    {view === "all" ? <button type="button" className="mt-4 h-11 rounded-lg bg-[#1c1b19] px-4 text-sm text-[#faf8f3]" onClick={() => setCompose(true)}>첫 메모 저장</button> : null}
                  </div>
                ) : (
                  <ul className="flex flex-col gap-2">
                    {items.map((memo) => (
                      <li key={memo.id}>
                        <button type="button" onClick={() => openMemo(memo.id)} className={`w-full rounded-3xl border px-4 py-3 text-left ${detail?.id === memo.id ? "border-[#1c1b19] bg-[#faf8f3]" : "border-[#e3ddd2] bg-[#faf8f3]/80"}`}>
                          <div className="flex items-baseline justify-between gap-3">
                            <p className="truncate font-medium">{titleOf(memo)}</p>
                            <time className="shrink-0 text-xs text-[#8d867c]">{when(memo.created_at)}</time>
                          </div>
                          <p className="mt-1 line-clamp-2 text-sm text-[#6e685f]">{memo.ai_summary || memo.user_intent || memo.original_text || "첨부"}</p>
                          <div className="mt-2 flex flex-wrap gap-1">
                            {memo.review_state === "needs_review" ? <span className="rounded-full bg-[#ebe6dc] px-2 py-0.5 text-xs text-[#8a5a12]">검토</span> : null}
                            {memo.tags.slice(0, 3).map((t) => <span key={t} className="rounded-full bg-[#ebe6dc] px-2 py-0.5 text-xs text-[#6e685f]">{t}</span>)}
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <Detail
                memo={detail}
                categories={categories}
                projects={projects}
                onChange={async (memo) => {
                  setDetail(memo);
                  await loadList();
                  await loadTax();
                }}
                onClose={() => setDetail(null)}
                onError={setError}
              />
            </div>
          ) : null}
          {view === "briefing" && brief ? (
            <section className="px-4 py-6 md:px-8">
              <h1 className="font-serif text-3xl">브리핑</h1>
              <p className="mt-1 text-sm text-[#6e685f]">숫자는 저장된 메모만 셉니다.</p>
              <dl className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[["전체", brief.total], ["검토", brief.needsReview], ["7일", brief.week], ["미활용 아이디어", brief.unusedIdeas]].map(([label, value]) => (
                  <div key={String(label)} className="rounded-3xl border border-[#e3ddd2] bg-[#faf8f3] px-4 py-3">
                    <dt className="text-xs text-[#6e685f]">{label}</dt>
                    <dd className="font-serif text-3xl tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
              <ul className="mt-6 flex flex-col gap-2">
                {brief.recent.map((row) => (
                  <li key={row.id}><button type="button" className="text-sm underline" onClick={() => { setView("all"); openMemo(row.id); }}>{row.title}</button></li>
                ))}
              </ul>
              {briefText ? <p className="mt-6 max-w-prose whitespace-pre-wrap text-sm leading-6">{briefText}</p> : null}
              <button type="button" className="mt-5 h-11 rounded-lg bg-[#1c1b19] px-4 text-sm text-[#faf8f3]" onClick={async () => {
                const res = await fetch("/api/ai/briefing", { method: "POST" });
                const data = await res.json();
                if (!res.ok) setError(data.error || "브리핑 실패");
                else setBriefText(data.text);
              }}>최근 메모로 짧은 브리핑</button>
            </section>
          ) : null}
          {view === "organize" ? (
            <Organize tags={tags} categories={categories} projects={projects} onChange={loadTax} onError={setError} />
          ) : null}
          {view === "settings" ? (
            <section className="max-w-xl px-4 py-6 md:px-8">
              <h1 className="font-serif text-3xl">설정</h1>
              <p className="mt-2 text-sm leading-6 text-[#6e685f]">시간은 서울 기준입니다. 메모는 로그인한 계정에만 묶입니다.</p>
              <label className="mt-6 flex items-center justify-between gap-4 rounded-3xl border border-[#e3ddd2] bg-[#faf8f3] px-4 py-4">
                <span className="text-sm">저장할 때 자동 분석</span>
                <input type="checkbox" checked={auto} onChange={async (e) => {
                  setAuto(e.target.checked);
                  await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ autoAnalyze: e.target.checked }) });
                }} />
              </label>
              <button type="button" className="mt-4 h-11 rounded-lg border border-[#e3ddd2] bg-[#faf8f3] px-4 text-sm" onClick={async () => {
                const res = await fetch("/api/export");
                const blob = await res.blob();
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = "nuni-moa-export.json";
                a.click();
                URL.revokeObjectURL(url);
              }}>내 메모 JSON으로 보내기</button>
            </section>
          ) : null}
        </div>
      </div>
      {compose ? <Composer onClose={() => setCompose(false)} onSaved={async (id) => { setCompose(false); setView("all"); await loadList(); await loadTax(); await openMemo(id); }} onError={setError} /> : null}
    </div>
  );
}

function Composer({ onClose, onSaved, onError }: { onClose: () => void; onSaved: (id: string) => Promise<void>; onError: (m: string) => void }) {
  const [text, setText] = useState("");
  const [intent, setIntent] = useState("");
  const [url, setUrl] = useState("");
  const [tags, setTags] = useState("");
  const [source, setSource] = useState("web");
  const [busy, setBusy] = useState(false);
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/30 sm:items-center sm:p-6">
      <form className="w-full max-w-lg rounded-t-3xl bg-[#f3f0e8] p-5 sm:rounded-3xl" onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const res = await fetch("/api/memos", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, intent, url, source, tags: tags.split(",").map((t) => t.trim()).filter(Boolean) }),
        });
        const data = await res.json();
        setBusy(false);
        if (!res.ok) { onError(data.error || "저장하지 못했습니다."); return; }
        await onSaved(data.id);
      }}>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-serif text-2xl">빠르게 저장</h2>
          <button type="button" onClick={onClose}>닫기</button>
        </div>
        <textarea className="min-h-28 w-full rounded-lg border border-[#e3ddd2] bg-[#faf8f3] px-3 py-2 text-sm" placeholder="떠오른 문장" value={text} onChange={(e) => setText(e.target.value)} autoFocus />
        <input className="mt-2 h-11 w-full rounded-lg border border-[#e3ddd2] bg-[#faf8f3] px-3 text-sm" placeholder="주소 (선택)" value={url} onChange={(e) => setUrl(e.target.value)} />
        <input className="mt-2 h-11 w-full rounded-lg border border-[#e3ddd2] bg-[#faf8f3] px-3 text-sm" placeholder="저장한 이유 (선택)" value={intent} onChange={(e) => setIntent(e.target.value)} />
        <input className="mt-2 h-11 w-full rounded-lg border border-[#e3ddd2] bg-[#faf8f3] px-3 text-sm" placeholder="태그, 쉼표로. 본문 #태그도 남습니다" value={tags} onChange={(e) => setTags(e.target.value)} />
        <select className="mt-2 h-11 w-full rounded-lg border border-[#e3ddd2] bg-[#faf8f3] px-3 text-sm" value={source} onChange={(e) => setSource(e.target.value)} aria-label="출처">
          <option value="web">직접 입력</option>
          <option value="share">공유</option>
          <option value="telegram">텔레그램</option>
        </select>
        <button disabled={busy} className="mt-3 h-11 w-full rounded-lg bg-[#1c1b19] text-sm text-[#faf8f3]" type="submit">{busy ? "저장하는 중" : "저장"}</button>
      </form>
    </div>
  );
}

function Detail({ memo, categories, projects, onChange, onClose, onError }: {
  memo: MemoDetail | null;
  categories: Named[];
  projects: Named[];
  onChange: (memo: MemoDetail | null) => Promise<void>;
  onClose: () => void;
  onError: (m: string) => void;
}) {
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [intent, setIntent] = useState("");
  const [tagText, setTagText] = useState("");
  useEffect(() => {
    if (!memo) return;
    setTitle(memo.display_title || "");
    setText(memo.original_text || "");
    setIntent(memo.user_intent || "");
    setTagText((memo.tags || []).join(", "));
  }, [memo]);
  if (!memo) return <aside className="hidden border-l border-[#e3ddd2] px-6 py-10 text-sm text-[#6e685f] md:block">메모를 고르면 원문과 분석을 나란히 봅니다.</aside>;

  async function patch(body: Record<string, unknown>) {
    const res = await fetch("/api/memos", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: memo!.id, ...body }) });
    const data = await res.json();
    if (!res.ok) { onError(data.error || "저장하지 못했습니다."); return; }
    await onChange(data.memo || null);
  }

  const suggestions = (memo.suggested_tags || []).filter((name) => !(memo.tags || []).some((t) => t.toLowerCase() === name.toLowerCase()));
  return (
    <aside className="border-[#e3ddd2] px-4 py-4 md:border-l">
      <div className="mb-3 flex justify-between text-xs text-[#8d867c]">
        <span>{when(memo.created_at)}</span>
        <button type="button" className="md:hidden" onClick={onClose}>목록</button>
      </div>
      <label className="text-xs text-[#6e685f]">제목<input className="mt-1 h-11 w-full rounded-lg border border-[#e3ddd2] bg-[#faf8f3] px-3 text-sm" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <div className="mt-3 rounded-3xl border border-[#e3ddd2] bg-[#faf8f3] p-4">
        <p className="text-xs text-[#8d867c]">원문</p>
        <textarea className="mt-2 min-h-24 w-full bg-transparent text-sm" value={text} onChange={(e) => setText(e.target.value)} />
        {memo.source_url ? <a className="mt-2 block text-sm underline" href={memo.source_url} target="_blank" rel="noreferrer">{memo.source_url}</a> : null}
      </div>
      <div className="mt-3 rounded-3xl border border-dashed border-[#e3ddd2] p-4">
        <p className="text-xs text-[#8d867c]">분석 · 추정</p>
        <p className="mt-2 text-sm">{memo.ai_summary || "아직 분석이 없습니다. 원문만으로도 검색됩니다."}</p>
        {memo.intent_guess ? <p className="mt-2 text-sm text-[#6e685f]">{memo.intent_status === "user_confirmed" ? "확인됨" : "추정"} — {memo.intent_guess}</p> : null}
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className="h-10 rounded-lg border border-[#e3ddd2] px-3 text-sm" onClick={async () => {
            const res = await fetch("/api/memos/analyze", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: memo.id }) });
            if (!res.ok) { const data = await res.json(); onError(data.error || "분석 실패"); return; }
            const again = await fetch(`/api/memos?id=${memo.id}`);
            const data = await again.json();
            await onChange(data.memo);
          }}>다시 분석</button>
          {memo.intent_status === "inferred" ? <button type="button" className="h-10 rounded-lg border border-[#e3ddd2] px-3 text-sm" onClick={() => patch({ confirmIntent: true })}>이 추정으로 확정</button> : null}
        </div>
      </div>
      <label className="mt-3 block text-xs text-[#6e685f]">내가 적은 저장 이유<input className="mt-1 h-11 w-full rounded-lg border border-[#e3ddd2] bg-[#faf8f3] px-3 text-sm" value={intent} onChange={(e) => setIntent(e.target.value)} /></label>
      <label className="mt-2 block text-xs text-[#6e685f]">내 태그<input className="mt-1 h-11 w-full rounded-lg border border-[#e3ddd2] bg-[#faf8f3] px-3 text-sm" value={tagText} onChange={(e) => setTagText(e.target.value)} /></label>
      <div className="mt-2 flex flex-wrap gap-2">
        {suggestions.map((name) => <button key={name} type="button" className="h-8 rounded-full bg-[#ebe6dc] px-3 text-xs" onClick={() => patch({ acceptTag: name })}>제안 {name} 받아들이기</button>)}
      </div>
      <div className="mt-3 flex flex-wrap gap-1">
        {PURPOSES.map(([id, label]) => {
          const on = (memo.user_purposes || "").split(",").includes(id);
          return <button key={id} type="button" className={`h-8 rounded-full px-3 text-xs ${on ? "bg-[#1c1b19] text-[#faf8f3]" : "bg-[#ebe6dc]"}`} onClick={() => {
            const cur = new Set((memo.user_purposes || "").split(",").filter(Boolean));
            if (cur.has(id)) cur.delete(id); else cur.add(id);
            patch({ userPurposes: [...cur].join(",") });
          }}>{label}</button>;
        })}
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <select className="h-11 rounded-lg border border-[#e3ddd2] bg-[#faf8f3] px-3 text-sm" value={memo.category_id || ""} onChange={(e) => patch({ categoryId: e.target.value || null })} aria-label="주제">
          <option value="">주제 없음</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select className="h-11 rounded-lg border border-[#e3ddd2] bg-[#faf8f3] px-3 text-sm" value={memo.project_id || ""} onChange={(e) => patch({ projectId: e.target.value || null })} aria-label="프로젝트">
          <option value="">프로젝트 없음</option>
          {projects.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </div>
      {memo.category_suggestion && !memo.category_id ? <button type="button" className="mt-2 text-xs underline" onClick={() => patch({ acceptCategory: memo.category_suggestion })}>주제 제안 「{memo.category_suggestion}」 적용</button> : null}
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" className="h-11 rounded-lg bg-[#1c1b19] px-4 text-sm text-[#faf8f3]" onClick={() => patch({ displayTitle: title, text, intent, tags: tagText.split(",").map((t) => t.trim()).filter(Boolean), reviewState: memo.review_state === "needs_review" ? "reviewed" : memo.review_state })}>수정 저장</button>
        {memo.deleted_at ? (
          <>
            <button type="button" className="h-11 rounded-lg border border-[#e3ddd2] px-3 text-sm" onClick={() => patch({ deleted: false })}>복구</button>
            <button type="button" className="h-11 rounded-lg border border-[#e3ddd2] px-3 text-sm" onClick={() => patch({ purge: true }).then(onClose)}>영구 삭제</button>
          </>
        ) : <button type="button" className="h-11 rounded-lg border border-[#e3ddd2] px-3 text-sm" onClick={() => patch({ deleted: true }).then(onClose)}>휴지통</button>}
      </div>
    </aside>
  );
}

function Organize({ tags, categories, projects, onChange, onError }: { tags: Named[]; categories: Named[]; projects: Named[]; onChange: () => Promise<void>; onError: (m: string) => void }) {
  return (
    <section className="px-4 py-6 md:px-8">
      <h1 className="font-serif text-3xl">주제 · 태그 · 프로젝트</h1>
      <p className="mt-1 text-sm text-[#6e685f]">아래 주제는 누르기 전에는 만들어지지 않습니다.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {TOPICS.map((name) => <button key={name} type="button" className="h-8 rounded-full bg-[#ebe6dc] px-3 text-xs" onClick={() => addNamed("category", name, onChange, onError)}>{name} 추가</button>)}
      </div>
      <div className="mt-6 grid gap-6 md:grid-cols-3">
        <NamedColumn title="태그" kind="tag" items={tags} onChange={onChange} onError={onError} />
        <NamedColumn title="주제" kind="category" items={categories} onChange={onChange} onError={onError} />
        <NamedColumn title="프로젝트" kind="project" items={projects} onChange={onChange} onError={onError} />
      </div>
    </section>
  );
}

async function addNamed(kind: string, name: string, onChange: () => Promise<void>, onError: (m: string) => void) {
  const res = await fetch("/api/taxonomy", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, name }) });
  const data = await res.json();
  if (!res.ok) onError(data.error || "추가하지 못했습니다.");
  else await onChange();
}

function NamedColumn({ title, kind, items, onChange, onError }: { title: string; kind: string; items: Named[]; onChange: () => Promise<void>; onError: (m: string) => void }) {
  const [name, setName] = useState("");
  return (
    <div>
      <h2 className="text-sm font-medium">{title}</h2>
      <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (!name.trim()) return; addNamed(kind, name, onChange, onError).then(() => setName("")); }}>
        <input className="h-11 flex-1 rounded-lg border border-[#e3ddd2] bg-[#faf8f3] px-3 text-sm" value={name} onChange={(e) => setName(e.target.value)} placeholder="이름" />
        <button className="h-11 rounded-lg bg-[#1c1b19] px-3 text-sm text-[#faf8f3]" type="submit">추가</button>
      </form>
      <ul className="mt-3 flex flex-col gap-1 text-sm">
        {items.map((item) => (
          <li key={item.id} className="flex justify-between gap-2">
            {item.name}
            <button type="button" className="text-xs underline" onClick={async () => {
              await fetch(`/api/taxonomy?kind=${kind}&id=${item.id}`, { method: "DELETE" });
              await onChange();
            }}>삭제</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
