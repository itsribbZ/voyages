-- 004: suppression list — never email an address that unsubscribed or hard-bounced.
-- One-click unsubscribe + bounce auto-suppression are 2026 Gmail/Yahoo requirements and
-- the #1 way to keep the spam-complaint + bounce rates under their enforcement cliffs.
-- Run in Supabase SQL Editor. Idempotent.

create table if not exists suppressions (
  email text primary key,
  reason text not null default 'unsubscribed',  -- 'unsubscribed' | 'hard_bounce' | 'manual'
  created_at timestamptz default now()
);

create index if not exists idx_suppressions_reason on suppressions(reason);

alter table suppressions enable row level security;
create policy "Allow all for anon" on suppressions for all using (true) with check (true);
