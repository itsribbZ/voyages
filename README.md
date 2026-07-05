# SyncScout — A&R Outreach Engine

**Find rising artists, discover the right contact, and run compliant cold-email outreach — end to end.**

SyncScout is an artist-discovery and outreach platform for music publishing A&R. It scans Spotify for artists in a target listener band, scores them for sync/signing relevance, finds a verified management or booking email, and runs deliverability-aware email campaigns with warm-up ramping, reply detection, and one-click unsubscribe — all backed by Postgres row-level security.

Built for and used in my day-to-day A&R workflow at Voyager Publishing — every lead is gated by an automated entity-verification pass before any contact is confirmed.

## Features

- **Spotify discovery** — scan by genre and monthly-listener band, then enrich with audience and catalog signals
- **Relevance scoring** — multi-factor score that ranks artists by sync/signing fit before you spend a contact-find on them
- **Contact finding** — resolves a management/booking email from public sources (artist site, SoundCloud, MusicBrainz), verified and confidence-tagged, with a local-LLM extraction pass and a TTL cache to avoid rework
- **Publishing check** — flags artists that already appear to be published/signed so you don't waste outreach
- **Deliverability engine** — Gmail-SMTP sending with warm-up ramp, daily send caps, steady-state throttling, and a mail-test/status dashboard
- **Reply detection** — polls the inbox and links replies back to the artist record
- **Compliance built in** — signed unsubscribe links, suppression list, and outreach guards that block sends to opted-out or already-contacted leads
- **Bulk workflows** — CSV import, batch contact-find, templated composer, and bulk send from the UI
- **Row-level security** — every table ships with Supabase RLS migrations

## Tech Stack

| Layer | Choice |
|---|---|
| Framework | Next.js 16 (App Router) + TypeScript |
| Database | Supabase (Postgres + RLS) |
| Discovery | Spotify Web API |
| Email | Gmail SMTP + app password |
| Contact extraction | Local LLM via Ollama |
| Deploy | Vercel |

## Quick Start

```bash
git clone https://github.com/itsribbZ/voyages.git
cd voyages
npm install

# Configure environment
cp .env.example .env.local
#   → fill in Supabase, Spotify, and Gmail credentials

# Apply database schema
#   run the SQL in supabase/migrations/ against your Supabase project (in order)

# Run the dev server
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## Configuration

All configuration is via environment variables — see [`.env.example`](.env.example) for the full list. Key groups:

- **Supabase** — `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
- **Spotify** — `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`
- **Email** — `GMAIL_ADDRESS`, `GMAIL_APP_PASSWORD`, `SENDER_NAME`, `UNSUBSCRIBE_SECRET`
- **Deliverability** — `WARMUP_START_DATE`, `WARMUP_STEADY_STATE`, `DAILY_SEND_CAP`
- **Contact extraction** — `OLLAMA_URL`, `OLLAMA_MODEL`

## Project Structure

```
src/
  app/
    api/            # Route handlers: contacts, email, spotify, deliverability, unsubscribe
    artists/        # Artist table + scoring UI
    outreach/       # Campaign / send UI
    templates/      # Email template editor
    settings/       # Config + deliverability dashboard
  components/       # ArtistTable, EmailComposer, ContactFinderModal, ...
  lib/              # scoring, contact-finder, deliverability, spotify, email, guards
supabase/migrations/  # Postgres schema + RLS (001–005)
tests/              # Unit tests for scoring, guards, extraction, deliverability
```

## Testing

```bash
npm test
```

Covers scoring, outreach guards, contact extraction, deliverability math, publishing checks, and the finder cache.

## Compliance

SyncScout is built for **permission-respecting** outreach:

- Every email carries a signed, one-click unsubscribe link.
- A suppression list and outreach guards block sends to opted-out, bounced, or previously-contacted leads.
- Contact data is sourced from publicly listed business/management addresses only.

> Operators are responsible for complying with CAN-SPAM, GDPR, and local anti-spam law in their jurisdiction.

---

Built by [@itsribbZ](https://github.com/itsribbZ) for A&R at Voyager Publishing.
