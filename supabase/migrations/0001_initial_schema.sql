-- Moa initial schema
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  timezone text default 'Asia/Seoul',
  role text default 'user' check (role in ('user', 'admin')),
  created_at timestamptz default now()
);
alter table public.profiles enable row level security;
create policy "Users can view own profile" on public.profiles for select using (auth.uid() = id);

create table if not exists public.memos (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  original_text text,
  user_intent text,
  source text,
  created_at timestamptz default now(),
  deleted_at timestamptz
);
alter table public.memos enable row level security;
create policy "Users can manage own memos" on public.memos for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
