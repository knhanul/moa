create table if not exists public.ai_analysis (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  memo_id uuid not null references public.memos(id) on delete cascade,
  title text,
  summary text,
  intent_status text,
  created_at timestamptz default now()
);
alter table public.ai_analysis enable row level security;
create policy "Users view own analysis" on public.ai_analysis for select using (auth.uid() = user_id);
