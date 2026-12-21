-- Paste into the Supabase dashboard: SQL Editor -> New query -> Run. Safe to run more than once.
-- What the restaurant TV shows (tooning.co/tv), edited on /posters. Open to anon, like the rest
-- of this app: anyone holding the anon key can change it.

create table if not exists public.tv_screen (id int primary key default 1 check (id = 1), config jsonb not null, updated_at timestamptz not null default now());
alter table public.tv_screen enable row level security;
drop policy if exists tv_open on public.tv_screen;
create policy tv_open on public.tv_screen for all to anon using (true) with check (true);
