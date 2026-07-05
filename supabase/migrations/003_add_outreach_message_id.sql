-- 003: add message_id to outreach (Phase A — reply threading + bounce matching)
-- Run in Supabase SQL Editor. Safe + idempotent. The send route writes message_id
-- defensively, so sends work whether or not this has been applied yet.

alter table outreach add column if not exists message_id text;
create index if not exists idx_outreach_message_id on outreach(message_id);
