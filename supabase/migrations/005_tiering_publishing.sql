-- 005: tiering + publishing verification + listener history (qualify upgrade 2026-06-23)
-- Tiers on TRUE monthly listeners: basic 40k+ / dub 100k+ / big 250k+ / below <40k.
-- publishing_status replaces the hardcoded has_publishing=false (the lead-validity gate).
-- listener_history enables self-built momentum scoring. Run in Supabase SQL Editor. Idempotent.

alter table artists add column if not exists tier text default 'below'
  check (tier in ('big', 'dub', 'basic', 'below'));
alter table artists add column if not exists tier_basis text default 'unknown';        -- monthly_listeners | followers_fallback | unknown
alter table artists add column if not exists publishing_status text default 'unknown'
  check (publishing_status in ('verified_none', 'unknown', 'has_deal'));
alter table artists add column if not exists publishing_confidence real;                -- 0..1
alter table artists add column if not exists publishing_evidence text;
alter table artists add column if not exists last_release_date date;
alter table artists add column if not exists momentum_notes text;                       -- manual: TikTok velocity / save-rate (not auto-collectable)

create index if not exists idx_artists_tier on artists(tier);

create table if not exists listener_history (
  id uuid primary key default gen_random_uuid(),
  artist_id uuid references artists(id) on delete cascade,
  monthly_listeners integer,
  captured_at timestamptz default now()
);
create index if not exists idx_listener_history_artist on listener_history(artist_id, captured_at desc);

alter table listener_history enable row level security;
create policy "Allow all for anon" on listener_history for all using (true) with check (true);
