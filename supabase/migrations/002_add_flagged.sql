-- Add flagged artist support
-- Flagged artists are highlighted and blocked from 1-click email sends
alter table artists add column if not exists flagged boolean default false;
alter table artists add column if not exists flag_reason text;

create index if not exists idx_artists_flagged on artists(flagged) where flagged = true;
