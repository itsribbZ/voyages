"use client";

import { useState, useEffect, useRef } from "react";
import { X, Search, CheckCircle, AlertCircle, Loader2, Shield, Globe, BookOpen, AtSign } from "lucide-react";
import type { Artist } from "@/types";

interface ContactCandidate {
  email: string;
  name: string | null;
  role: "management" | "booking" | "general" | "press";
  source: string;
  confidence: "high" | "medium" | "low";
  relevance: number;
}

interface ContactFinderModalProps {
  open: boolean;
  onClose: () => void;
  artist: Artist | null;
  onVerified: () => void;
}

const CONFIDENCE_STYLE = {
  high: { label: "High", color: "text-green-400", bg: "bg-green-400/10" },
  medium: { label: "Medium", color: "text-yellow-400", bg: "bg-yellow-400/10" },
  low: { label: "Low", color: "text-red-400", bg: "bg-red-400/10" },
};

const ROLE_LABEL: Record<string, string> = {
  management: "Management",
  booking: "Booking",
  general: "General",
  press: "Press/PR",
};

export default function ContactFinderModal({ open, onClose, artist, onVerified }: ContactFinderModalProps) {
  const [searching, setSearching] = useState(false);
  const [candidates, setCandidates] = useState<ContactCandidate[]>([]);
  const [instagramUrl, setInstagramUrl] = useState<string | null>(null);
  const [debug, setDebug] = useState<string[]>([]);
  const [searched, setSearched] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [saved, setSaved] = useState<Set<string>>(new Set());
  const [manualEmail, setManualEmail] = useState("");
  const prevArtistId = useRef<string | null>(null);

  // Reset all state when a different artist is opened
  useEffect(() => {
    if (artist && artist.id !== prevArtistId.current) {
      prevArtistId.current = artist.id;
      setCandidates([]);
      setInstagramUrl(null);
      setDebug([]);
      setSearched(false);
      setSaving(null);
      setSaved(new Set());
      setManualEmail("");
      setSearching(false);
    }
  }, [artist]);

  if (!open || !artist) return null;

  async function handleSearch() {
    setSearching(true);
    setCandidates([]);
    setInstagramUrl(null);
    setDebug([]);
    setSaved(new Set());

    try {
      const res = await fetch("/api/contacts/find", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ artistId: artist!.id, artistName: artist!.name }),
      });

      const data = await res.json();
      setCandidates(data.candidates || []);
      setInstagramUrl(data.instagram || null);
      setDebug(data.debug || []);
    } catch {
      setDebug(["Search failed — check console"]);
    } finally {
      setSearching(false);
      setSearched(true);
    }
  }

  async function handleVerify(candidate: ContactCandidate) {
    setSaving(candidate.email);
    try {
      const res = await fetch("/api/contacts/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          artistId: artist!.id,
          email: candidate.email,
          name: candidate.name,
          role: candidate.role,
          source: candidate.source,
        }),
      });

      if (res.ok) {
        setSaved((prev) => new Set(prev).add(candidate.email));
        onVerified();
      }
    } finally {
      setSaving(null);
    }
  }

  async function handleManualSave() {
    if (!manualEmail.trim()) return;
    setSaving(manualEmail);
    try {
      const res = await fetch("/api/contacts/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          artistId: artist!.id,
          email: manualEmail.trim(),
          name: null,
          role: "management",
          source: "Manual entry",
        }),
      });

      if (res.ok) {
        setSaved((prev) => new Set(prev).add(manualEmail.trim()));
        setManualEmail("");
        onVerified();
      }
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
      <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl w-full max-w-lg max-h-[80vh] flex flex-col">
        <div className="flex items-center justify-between p-5 border-b border-[var(--border)]">
          <div>
            <h2 className="text-lg font-semibold">Find Contacts</h2>
            <p className="text-sm text-gray-400">{artist.name}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-white">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 flex-1 overflow-y-auto space-y-4">
          {/* Search button */}
          {!searched && !searching && (
            <button
              onClick={handleSearch}
              className="w-full flex items-center justify-center gap-2 px-4 py-3 bg-purple-500/10 border border-purple-500/30 text-purple-300 hover:bg-purple-500/20 rounded-lg text-sm font-medium transition-colors"
            >
              <Search className="w-4 h-4" />
              Search for {artist.name}&apos;s contacts
            </button>
          )}

          {/* Loading */}
          {searching && (
            <div className="flex flex-col items-center gap-3 py-8">
              <Loader2 className="w-5 h-5 text-purple-400 animate-spin" />
              <span className="text-sm text-gray-400">Checking Spotify &amp; Instagram...</span>
            </div>
          )}

          {/* Results */}
          {searched && !searching && (
            <>
              {candidates.length > 0 ? (
                <div className="space-y-2">
                  <p className="text-xs text-gray-500 uppercase tracking-wider font-semibold">
                    {candidates.length} contact{candidates.length !== 1 ? "s" : ""} found — verify before saving
                  </p>
                  {candidates.map((c) => {
                    const conf = CONFIDENCE_STYLE[c.confidence];
                    const isSaved = saved.has(c.email);
                    return (
                      <div
                        key={c.email}
                        className="bg-[var(--background)] border border-[var(--border)] rounded-lg p-3 flex items-center justify-between"
                      >
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 mb-1">
                            <span className={`text-[11px] font-bold px-1.5 py-0.5 rounded ${
                              c.relevance >= 70 ? "bg-green-500/20 text-green-400" :
                              c.relevance >= 40 ? "bg-yellow-500/20 text-yellow-400" :
                              "bg-red-500/20 text-red-400"
                            }`}>
                              {c.relevance}%
                            </span>
                            <span className="text-sm font-medium text-white truncate">{c.email}</span>
                            <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${conf.bg} ${conf.color}`}>
                              {conf.label}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 text-xs text-gray-500">
                            <span className="text-gray-400">{ROLE_LABEL[c.role]}</span>
                            <span>·</span>
                            <span className="flex items-center gap-1">
                              {c.source.includes("Spotify") ? (
                                <Globe className="w-3 h-3" />
                              ) : c.source.includes("Instagram") ? (
                                <AtSign className="w-3 h-3" />
                              ) : c.source.includes("directory") ? (
                                <BookOpen className="w-3 h-3" />
                              ) : (
                                <Search className="w-3 h-3" />
                              )}
                              {c.source}
                            </span>
                          </div>
                        </div>
                        {isSaved ? (
                          <div className="flex items-center gap-1 text-green-400 text-xs">
                            <CheckCircle className="w-4 h-4" />
                            Saved
                          </div>
                        ) : (
                          <button
                            onClick={() => handleVerify(c)}
                            disabled={saving === c.email}
                            className="flex items-center gap-1 px-3 py-1.5 bg-green-500/10 border border-green-500/30 text-green-400 hover:bg-green-500/20 rounded-lg text-xs font-medium transition-colors disabled:opacity-50"
                          >
                            <Shield className="w-3 h-3" />
                            {saving === c.email ? "Saving..." : "Verify & Save"}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : instagramUrl ? (
                /* No emails but Instagram found */
                <div className="text-center py-6">
                  <AtSign className="w-8 h-8 text-pink-400 mx-auto mb-3" />
                  <p className="text-sm text-gray-300 mb-1">No emails found automatically</p>
                  <p className="text-xs text-gray-500 mb-4">
                    Check their Instagram bio for contact info:
                  </p>
                  <a
                    href={instagramUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 px-4 py-2.5 bg-pink-500/10 border border-pink-500/30 text-pink-300 hover:bg-pink-500/20 rounded-lg text-sm font-medium transition-colors"
                  >
                    <AtSign className="w-4 h-4" />
                    @{instagramUrl.split("/").filter(Boolean).pop()}
                  </a>
                </div>
              ) : (
                /* Nothing found */
                <div className="text-center py-6">
                  <AlertCircle className="w-8 h-8 text-gray-500 mx-auto mb-2" />
                  <p className="text-sm text-gray-400">No contacts or Instagram found.</p>
                  <p className="text-xs text-gray-500 mt-1">
                    Try Pollstar or manual search.
                  </p>
                </div>
              )}

              {/* Instagram link (when emails WERE found too) */}
              {candidates.length > 0 && instagramUrl && (
                <a
                  href={instagramUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 text-xs text-pink-400 hover:text-pink-300 transition-colors"
                >
                  <AtSign className="w-3.5 h-3.5" />
                  @{instagramUrl.split("/").filter(Boolean).pop()}
                </a>
              )}

              {/* Manual entry fallback */}
              <div className="border-t border-[var(--border)] pt-4 mt-4">
                <p className="text-xs text-gray-500 mb-2">Or enter a contact manually:</p>
                <div className="flex gap-2">
                  <input
                    type="email"
                    value={manualEmail}
                    onChange={(e) => setManualEmail(e.target.value)}
                    placeholder="management@example.com"
                    className="flex-1 bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white"
                  />
                  <button
                    onClick={handleManualSave}
                    disabled={!manualEmail.trim() || saving === manualEmail}
                    className="px-4 py-2 bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white rounded-lg text-sm font-medium transition-colors"
                  >
                    Save
                  </button>
                </div>
              </div>

              {/* Debug */}
              {debug.length > 0 && (
                <details className="text-xs text-gray-600 mt-2">
                  <summary className="cursor-pointer hover:text-gray-400">Debug info</summary>
                  <ul className="mt-1 space-y-0.5 pl-3">
                    {debug.map((d, i) => (
                      <li key={i}>{d}</li>
                    ))}
                  </ul>
                </details>
              )}

              {/* Re-search */}
              <button
                onClick={handleSearch}
                className="w-full text-center text-xs text-gray-500 hover:text-gray-300 py-2"
              >
                Search again
              </button>
            </>
          )}
        </div>

        <div className="p-5 border-t border-[var(--border)] flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-2 text-sm text-gray-400 hover:text-white"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
