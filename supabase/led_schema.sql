-- Paste into the Supabase dashboard: SQL Editor -> New query -> Run. Safe to run more than once.
-- Last LED settings chosen on /leds, so the ESP32 (CinemaLed repo) can restore them after a
-- reboot. Live changes don't go through this table: they are sent on the Realtime "leds"
-- broadcast channel. Open to anon, like the rest of this app.

create table if not exists public.led_state (id int primary key default 1 check (id = 1), state jsonb not null, updated_at timestamptz not null default now());
alter table public.led_state enable row level security;
drop policy if exists led_open on public.led_state;
create policy led_open on public.led_state for all to anon using (true) with check (true);
