export interface Artist {
  id: string;
  name: string;
  email: string | null;
  manager_name: string | null;
  manager_email: string | null;
  spotify_id: string | null;
  spotify_url: string | null;
  monthly_listeners: number | null;
  spotify_followers: number | null;
  spotify_popularity: number | null;
  genres: string[];
  top_tracks: SpotifyTrack[] | null;
  image_url: string | null;
  social_links: Record<string, string> | null;
  has_publishing: boolean;
  has_sync: boolean;
  tier: ArtistTier;
  tier_basis: "monthly_listeners" | "followers_fallback" | "unknown";
  publishing_status: PublishingStatus;
  publishing_confidence: number | null;
  publishing_evidence: string | null;
  last_release_date: string | null;
  momentum_notes: string | null;
  notes: string | null;
  flagged: boolean;
  flag_reason: string | null;
  score: number;
  status: ArtistStatus;
  created_at: string;
  updated_at: string;
}

export type ArtistTier = "big" | "dub" | "basic" | "below";
export type PublishingStatus = "verified_none" | "unknown" | "has_deal";

export type ArtistStatus =
  | "new"
  | "researching"
  | "qualified"
  | "contacted"
  | "responded"
  | "negotiating"
  | "signed"
  | "passed";

export const ARTIST_STATUSES: { value: ArtistStatus; label: string; color: string }[] = [
  { value: "new", label: "New", color: "bg-gray-500" },
  { value: "researching", label: "Researching", color: "bg-blue-500" },
  { value: "qualified", label: "Qualified", color: "bg-cyan-500" },
  { value: "contacted", label: "Contacted", color: "bg-yellow-500" },
  { value: "responded", label: "Responded", color: "bg-orange-500" },
  { value: "negotiating", label: "Negotiating", color: "bg-purple-500" },
  { value: "signed", label: "Signed", color: "bg-green-500" },
  { value: "passed", label: "Passed", color: "bg-red-500" },
];

export interface SpotifyTrack {
  name: string;
  url: string;
  preview_url: string | null;
}

export interface EmailTemplate {
  id: string;
  name: string;
  subject: string;
  body: string;
  is_default: boolean;
  created_at: string;
}

export interface Outreach {
  id: string;
  artist_id: string;
  template_id: string | null;
  to_email: string;
  subject: string;
  body: string;
  status: OutreachStatus;
  sent_at: string | null;
  opened_at: string | null;
  responded_at: string | null;
  notes: string | null;
  created_at: string;
  artist?: Artist;
}

export type OutreachStatus = "draft" | "sent" | "opened" | "responded" | "bounced";

export interface ActivityLog {
  id: string;
  artist_id: string;
  action: string;
  details: string | null;
  created_at: string;
  artist?: Artist;
}
