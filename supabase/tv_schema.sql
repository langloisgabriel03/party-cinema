-- Paste into the Supabase dashboard: SQL Editor -> New query -> Run. Safe to run more than once.
--
-- What the restaurant TV shows (tooning.co/tv), edited on /posters. Same trust model as the rest
-- of this app: no auth, so anyone holding the anon key can change it.

create table if not exists public.tv_screen (
  id         integer     primary key default 1 check (id = 1),
  config     jsonb       not null,
  updated_at timestamptz not null default now()
);

alter table public.tv_screen enable row level security;

drop policy if exists "The TV screen is viewable by everyone" on public.tv_screen;
create policy "The TV screen is viewable by everyone"
  on public.tv_screen for select to anon using (true);
drop policy if exists "Anyone can set up the TV screen" on public.tv_screen;
create policy "Anyone can set up the TV screen"
  on public.tv_screen for insert to anon with check (true);
drop policy if exists "Anyone can change the TV screen" on public.tv_screen;
create policy "Anyone can change the TV screen"
  on public.tv_screen for update to anon using (true) with check (true);

-- Leftovers from the earlier publish-code version of this script.
drop function if exists public.publish_tv_screen(text, jsonb);
drop table if exists public.tv_publish_code;
