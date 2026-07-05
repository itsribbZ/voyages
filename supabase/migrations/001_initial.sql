-- SyncScout Database Schema
-- Run this in Supabase SQL Editor (supabase.com > SQL Editor > New Query)

-- Artists table: your pipeline of prospects
create table if not exists artists (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text,
  manager_name text,
  manager_email text,
  spotify_id text,
  spotify_url text,
  monthly_listeners integer,
  spotify_followers integer,
  spotify_popularity integer,
  genres text[] default '{}',
  top_tracks jsonb,
  image_url text,
  social_links jsonb,
  has_publishing boolean default false,
  has_sync boolean default false,
  notes text,
  score integer default 0,
  status text default 'new' check (status in ('new', 'researching', 'qualified', 'contacted', 'responded', 'negotiating', 'signed', 'passed')),
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- Email templates
create table if not exists templates (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  subject text not null,
  body text not null,
  is_default boolean default false,
  created_at timestamptz default now()
);

-- Outreach / emails sent
create table if not exists outreach (
  id uuid primary key default gen_random_uuid(),
  artist_id uuid references artists(id) on delete set null,
  template_id uuid references templates(id) on delete set null,
  to_email text not null,
  subject text not null,
  body text not null,
  status text default 'sent' check (status in ('draft', 'sent', 'opened', 'responded', 'bounced')),
  sent_at timestamptz,
  opened_at timestamptz,
  responded_at timestamptz,
  notes text,
  created_at timestamptz default now()
);

-- Activity log for dashboard feed
create table if not exists activity_log (
  id uuid primary key default gen_random_uuid(),
  artist_id uuid references artists(id) on delete set null,
  action text not null,
  details text,
  created_at timestamptz default now()
);

-- Indexes for common queries
create index if not exists idx_artists_status on artists(status);
create index if not exists idx_artists_score on artists(score desc);
create index if not exists idx_outreach_artist on outreach(artist_id);
create index if not exists idx_outreach_status on outreach(status);
create index if not exists idx_activity_created on activity_log(created_at desc);

-- Disable RLS for single-user tool (enable + add policies if deploying publicly)
alter table artists enable row level security;
alter table templates enable row level security;
alter table outreach enable row level security;
alter table activity_log enable row level security;

-- Allow all operations for anon key (single-user mode)
create policy "Allow all for anon" on artists for all using (true) with check (true);
create policy "Allow all for anon" on templates for all using (true) with check (true);
create policy "Allow all for anon" on outreach for all using (true) with check (true);
create policy "Allow all for anon" on activity_log for all using (true) with check (true);
