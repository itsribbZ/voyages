"use client";

import { useState } from "react";
import { X, Radar, Loader2, CheckCircle, XCircle, Download, Plus, ChevronDown, ChevronUp } from "lucide-react";
import type { QualifiedArtist } from "@/lib/spotify-scanner";
import { SCAN_GENRES } from "@/lib/spotify-scanner";

interface SpotifyScannerModalProps {
  open: boolean;
  onClose: () => void;
  onImported: () => void;
}

type Phase = "config" | "scanning" | "results";

const GENRE_PRESETS: Record<string, string[]> = {
  "Indie / Alt": ["indie pop", "indie rock", "indie folk", "dream pop", "bedroom pop", "alt pop", "alternative"],
  "R&B / Soul": ["r&b", "alternative r&b", "neo soul", "indie soul"],
  "Electronic": ["synthpop", "electropop", "chillwave", "lo-fi", "indie electronic", "electronica"],
  "Folk / Acoustic": ["folk", "singer-songwriter", "acoustic"],
  "Rock": ["blues rock", "psychedelic rock", "post-rock", "shoegaze"],
  "Hip Hop": ["hip hop", "alternative hip hop", "conscious hip hop"],
  "Art / Chamber": ["art pop", "chamber pop", "ambient"],
};

export default function SpotifyScannerModal({ open, onClose, onImported }: SpotifyScannerModalProps) {
  const [phase, setPhase] = useState<Phase>("config");
  const [selectedGenres, setSelectedGenres] = useState<Set<string>>(new Set(SCAN_GENRES));
  const [minFollowers, setMinFollowers] = useState(40000);
  const [maxResults, setMaxResults] = useState(200);
  const [qualified, setQualified] = useState<QualifiedArtist[]>([]);
  const [stats, setStats] = useState<{
    totalScanned: number;
    totalNew: number;
    totalQualified: number;
    totalPassed: number;
    totalExisting: number;
  } | null>(null);
  const [debug, setDebug] = useState<string[]>([]);
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState(false);
  const [selectedForImport, setSelectedForImport] = useState<Set<string>>(new Set());
  const [showDebug, setShowDebug] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  function toggleGenre(genre: string) {
    setSelectedGenres((prev) => {
      const next = new Set(prev);
      if (next.has(genre)) next.delete(genre);
      else next.add(genre);
      return next;
    });
  }

  function togglePreset(genres: string[]) {
    setSelectedGenres((prev) => {
      const next = new Set(prev);
      const allSelected = genres.every((g) => next.has(g));
      if (allSelected) {
        genres.forEach((g) => next.delete(g));
      } else {
        genres.forEach((g) => next.add(g));
      }
      return next;
    });
  }

  async function handleScan() {
    setPhase("scanning");
    setError(null);
    setQualified([]);
    setStats(null);
    setDebug([]);
    setImported(false);

    try {
      const res = await fetch("/api/spotify/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          genres: Array.from(selectedGenres),
          minFollowers,
          maxResults,
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        setError(data.error || "Scan failed");
        setPhase("config");
        return;
      }

      setQualified(data.qualified || []);
      setStats({
        totalScanned: data.totalScanned,
        totalNew: data.totalNew,
        totalQualified: data.totalQualified,
        totalPassed: data.totalPassed,
        totalExisting: data.totalExisting,
      });
      setDebug(data.debug || []);
      setSelectedForImport(new Set((data.qualified || []).map((a: QualifiedArtist) => a.spotify_id)));
      setPhase("results");
    } catch {
      setError("Network error — check console");
      setPhase("config");
    }
  }

  async function handleImport() {
    const toImport = qualified.filter((a) => selectedForImport.has(a.spotify_id));
    if (toImport.length === 0) return;

    setImporting(true);
    try {
      const res = await fetch("/api/spotify/scan", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ artists: toImport }),
      });

      if (res.ok) {
        setImported(true);
        onImported();
      } else {
        const data = await res.json();
        setError(data.error || "Import failed");
      }
    } catch {
      setError("Import failed — check console");
    } finally {
      setImporting(false);
    }
  }

  function handleDownloadCSV() {
    const headers = [
      "name", "spotify_url", "followers", "popularity", "genres",
      "contact_email", "contact_role", "contact_confidence", "contact_relevance",
      "contact_source", "contact_name", "instagram", "website",
    ];

    const escape = (val: string) => {
      if (val.includes(",") || val.includes('"') || val.includes("\n")) {
        return `"${val.replace(/"/g, '""')}"`;
      }
      return val;
    };

    const rows = qualified.map((a) =>
      [
        escape(a.name), a.spotify_url, String(a.followers), String(a.popularity),
        escape(a.genres.join(", ")), a.contact_email, a.contact_role,
        a.contact_confidence, String(a.contact_relevance), escape(a.contact_source),
        a.contact_name || "", a.instagram || "", a.website || "",
      ].join(",")
    );

    const csv = [headers.join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `spotify-scan-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function handleReset() {
    setPhase("config");
    setQualified([]);
    setStats(null);
    setDebug([]);
    setImported(false);
    setError(null);
    setSelectedForImport(new Set());
  }

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
      <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl w-full max-w-2xl max-h-[85vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-5 border-b border-[var(--border)]">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-green-500/10 flex items-center justify-center">
              <Radar className="w-5 h-5 text-green-400" />
            </div>
            <div>
              <h2 className="text-lg font-semibold">Spotify Scanner</h2>
              <p className="text-xs text-gray-500">
                {phase === "config" && "Discover indie artists with verified contacts"}
                {phase === "scanning" && "Scanning Spotify & verifying contacts..."}
                {phase === "results" && `${qualified.length} artists with verified contacts`}
              </p>
            </div>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-white">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 flex-1 overflow-y-auto space-y-4">
          {error && (
            <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-3 text-sm text-red-400">
              {error}
            </div>
          )}

          {/* ── Config Phase ────────────────────────────────── */}
          {phase === "config" && (
            <>
              {/* Genre Presets */}
              <div>
                <label className="text-xs text-gray-500 uppercase tracking-wider font-semibold mb-2 block">
                  Genre Presets
                </label>
                <div className="flex flex-wrap gap-2">
                  {Object.entries(GENRE_PRESETS).map(([label, genres]) => {
                    const allSelected = genres.every((g) => selectedGenres.has(g));
                    return (
                      <button
                        key={label}
                        onClick={() => togglePreset(genres)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                          allSelected
                            ? "bg-green-500/20 text-green-400 border border-green-500/30"
                            : "bg-[var(--background)] text-gray-400 border border-[var(--border)] hover:text-white"
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                  <button
                    onClick={() => setSelectedGenres(new Set(SCAN_GENRES))}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--background)] text-gray-500 border border-[var(--border)] hover:text-white transition-colors"
                  >
                    Select All
                  </button>
                  <button
                    onClick={() => setSelectedGenres(new Set())}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--background)] text-gray-500 border border-[var(--border)] hover:text-white transition-colors"
                  >
                    Clear
                  </button>
                </div>
              </div>

              {/* Individual Genres */}
              <div>
                <label className="text-xs text-gray-500 uppercase tracking-wider font-semibold mb-2 block">
                  Genres ({selectedGenres.size} selected)
                </label>
                <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto">
                  {SCAN_GENRES.map((genre) => (
                    <button
                      key={genre}
                      onClick={() => toggleGenre(genre)}
                      className={`px-2 py-1 rounded text-[11px] transition-colors ${
                        selectedGenres.has(genre)
                          ? "bg-green-500/15 text-green-400 border border-green-500/20"
                          : "bg-[var(--background)] text-gray-500 border border-[var(--border)] hover:text-gray-300"
                      }`}
                    >
                      {genre}
                    </button>
                  ))}
                </div>
              </div>

              {/* Settings */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="text-xs text-gray-500 uppercase tracking-wider font-semibold mb-1.5 block">
                    Min Followers
                  </label>
                  <input
                    type="number"
                    value={minFollowers}
                    onChange={(e) => setMinFollowers(parseInt(e.target.value) || 40000)}
                    className="w-full bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white"
                  />
                  <p className="text-[10px] text-gray-600 mt-1">Minimum threshold (artists over 500k auto-filtered as major)</p>
                </div>
                <div>
                  <label className="text-xs text-gray-500 uppercase tracking-wider font-semibold mb-1.5 block">
                    Max Artists to Scan
                  </label>
                  <input
                    type="number"
                    value={maxResults}
                    onChange={(e) => setMaxResults(parseInt(e.target.value) || 200)}
                    className="w-full bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white"
                  />
                  <p className="text-[10px] text-gray-600 mt-1">Each gets contact-verified — more = slower</p>
                </div>
              </div>

              {/* Scan Button */}
              <button
                onClick={handleScan}
                disabled={selectedGenres.size === 0}
                className="w-full flex items-center justify-center gap-2 px-4 py-3 bg-green-500/10 border border-green-500/30 text-green-400 hover:bg-green-500/20 rounded-lg text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Radar className="w-4 h-4" />
                Scan Spotify &amp; Verify Contacts
              </button>

              <p className="text-[11px] text-gray-600 text-center">
                Scans Spotify for indie artists → filters out major labels → verifies contacts → only keeps artists with real emails
              </p>
            </>
          )}

          {/* ── Scanning Phase ──────────────────────────────── */}
          {phase === "scanning" && (
            <div className="flex flex-col items-center gap-4 py-12">
              <Loader2 className="w-8 h-8 text-green-400 animate-spin" />
              <div className="text-center">
                <p className="text-sm text-white font-medium">Scanning &amp; verifying contacts...</p>
                <p className="text-xs text-gray-500 mt-1">
                  Phase 1: Spotify discovery → Phase 2: Contact verification
                </p>
                <p className="text-xs text-gray-600 mt-3">
                  This can take several minutes for large scans.
                </p>
              </div>
            </div>
          )}

          {/* ── Results Phase ───────────────────────────────── */}
          {phase === "results" && (
            <>
              {/* Stats */}
              {stats && (
                <div className="grid grid-cols-4 gap-3">
                  <div className="bg-[var(--background)] rounded-lg p-3 text-center">
                    <p className="text-lg font-bold text-white">{stats.totalScanned}</p>
                    <p className="text-[10px] text-gray-500">Scanned</p>
                  </div>
                  <div className="bg-[var(--background)] rounded-lg p-3 text-center">
                    <p className="text-lg font-bold text-blue-400">{stats.totalNew}</p>
                    <p className="text-[10px] text-gray-500">New</p>
                  </div>
                  <div className="bg-[var(--background)] rounded-lg p-3 text-center">
                    <p className="text-lg font-bold text-green-400">{stats.totalQualified}</p>
                    <p className="text-[10px] text-gray-500">Qualified</p>
                  </div>
                  <div className="bg-[var(--background)] rounded-lg p-3 text-center">
                    <p className="text-lg font-bold text-red-400">{stats.totalPassed}</p>
                    <p className="text-[10px] text-gray-500">Passed</p>
                  </div>
                </div>
              )}

              {/* Qualified Artists List */}
              {qualified.length > 0 ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <p className="text-xs text-gray-500 uppercase tracking-wider font-semibold">
                      Verified Artists
                    </p>
                    <label className="flex items-center gap-2 text-xs text-gray-400 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedForImport.size === qualified.length}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedForImport(new Set(qualified.map((a) => a.spotify_id)));
                          } else {
                            setSelectedForImport(new Set());
                          }
                        }}
                        className="rounded border-gray-600"
                      />
                      Select all
                    </label>
                  </div>

                  <div className="space-y-1.5 max-h-64 overflow-y-auto">
                    {qualified.map((a) => (
                      <div
                        key={a.spotify_id}
                        className="bg-[var(--background)] border border-[var(--border)] rounded-lg p-3 flex items-center gap-3"
                      >
                        <input
                          type="checkbox"
                          checked={selectedForImport.has(a.spotify_id)}
                          onChange={(e) => {
                            setSelectedForImport((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(a.spotify_id);
                              else next.delete(a.spotify_id);
                              return next;
                            });
                          }}
                          className="rounded border-gray-600 shrink-0"
                        />
                        {a.image_url && (
                          <img
                            src={a.image_url}
                            alt={a.name}
                            className="w-8 h-8 rounded-full object-cover shrink-0"
                          />
                        )}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-medium text-white truncate">{a.name}</span>
                            <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${
                              a.contact_relevance >= 70
                                ? "bg-green-500/20 text-green-400"
                                : "bg-yellow-500/20 text-yellow-400"
                            }`}>
                              {a.contact_relevance}%
                            </span>
                          </div>
                          <div className="flex items-center gap-2 text-[11px] text-gray-500">
                            <span>{a.followers.toLocaleString()} followers</span>
                            <span>·</span>
                            <span className="text-gray-400 truncate">{a.contact_email}</span>
                            <span>·</span>
                            <span>{a.contact_role}</span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="text-center py-8">
                  <XCircle className="w-8 h-8 text-gray-500 mx-auto mb-2" />
                  <p className="text-sm text-gray-400">No artists with verified contacts found.</p>
                  <p className="text-xs text-gray-600 mt-1">Try different genres or lower the follower threshold.</p>
                </div>
              )}

              {/* Debug log */}
              {debug.length > 0 && (
                <div>
                  <button
                    onClick={() => setShowDebug(!showDebug)}
                    className="flex items-center gap-1 text-xs text-gray-600 hover:text-gray-400 transition-colors"
                  >
                    {showDebug ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                    Debug log ({debug.length} entries)
                  </button>
                  {showDebug && (
                    <ul className="mt-1.5 space-y-0.5 text-[11px] text-gray-600 max-h-40 overflow-y-auto pl-3 font-mono">
                      {debug.map((d, i) => (
                        <li key={i}>{d}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="p-5 border-t border-[var(--border)] flex items-center justify-between">
          {phase === "results" && qualified.length > 0 && (
            <div className="flex gap-2">
              <button
                onClick={handleDownloadCSV}
                className="flex items-center gap-1.5 px-3 py-2 bg-[var(--background)] border border-[var(--border)] rounded-lg text-xs text-gray-300 hover:text-white transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                Download CSV
              </button>
              {!imported ? (
                <button
                  onClick={handleImport}
                  disabled={importing || selectedForImport.size === 0}
                  className="flex items-center gap-1.5 px-4 py-2 bg-green-500/10 border border-green-500/30 text-green-400 hover:bg-green-500/20 rounded-lg text-xs font-medium transition-colors disabled:opacity-50"
                >
                  {importing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Plus className="w-3.5 h-3.5" />
                  )}
                  {importing ? "Importing..." : `Import ${selectedForImport.size} to Pipeline`}
                </button>
              ) : (
                <div className="flex items-center gap-1.5 text-green-400 text-xs">
                  <CheckCircle className="w-4 h-4" />
                  Imported to pipeline
                </div>
              )}
            </div>
          )}

          <div className="flex gap-2 ml-auto">
            {phase === "results" && (
              <button
                onClick={handleReset}
                className="px-4 py-2 text-sm text-gray-400 hover:text-white transition-colors"
              >
                New Scan
              </button>
            )}
            <button
              onClick={onClose}
              className="px-4 py-2 text-sm text-gray-400 hover:text-white transition-colors"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
