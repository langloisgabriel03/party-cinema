-- Paste into the Supabase dashboard: SQL Editor -> New query -> Run.
-- BEFORE running: replace PUT-YOUR-CODE-HERE (last statement) with your own publish code, at
-- least 8 characters. Do not commit the real code. The script fails until it is replaced.
--
-- What the restaurant TV shows (tooning.co/tv), edited on /posters. Unlike the rest of this app,
-- writing is NOT open to anon: a public screen should not be changeable by anyone holding the
-- anon key, so the only way in is publish_tv_screen(), which checks a code stored here.

create table public.tv_screen (
  id         integer     primary key default 1 check (id = 1),
  config     jsonb       not null,
  updated_at timestamptz not null default now()
);

alter table public.tv_screen enable row level security;

create policy "The TV screen is viewable by everyone"
  on public.tv_screen for select to anon using (true);
-- No insert/update/delete policy: writes go through publish_tv_screen().

create table public.tv_publish_code (
  id   integer primary key default 1 check (id = 1),
  code text    not null check (length(code) >= 8 and code <> 'PUT-YOUR-CODE-HERE')
);

alter table public.tv_publish_code enable row level security;
-- Deliberately zero policies: the anon key can never read the code.

create or replace function public.publish_tv_screen(p_code text, p_config jsonb)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not exists (select 1 from public.tv_publish_code where code = p_code) then
    raise exception 'Wrong publish code';
  end if;
  insert into public.tv_screen (id, config, updated_at) values (1, p_config, now())
  on conflict (id) do update set config = excluded.config, updated_at = excluded.updated_at;
end;
$$;

revoke all on function public.publish_tv_screen(text, jsonb) from public;
grant execute on function public.publish_tv_screen(text, jsonb) to anon;

-- To change the code later:  update public.tv_publish_code set code = '...';
insert into public.tv_publish_code (code) values ('PUT-YOUR-CODE-HERE');
