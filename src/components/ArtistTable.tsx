"use client";

import { useState } from "react";
import { Search, Send, Sparkles, ExternalLink, ChevronUp, ChevronDown, BookOpen, Trash2, AlertTriangle } from "lucide-react";
import ScoreBadge from "./ScoreBadge";
import type { Artist, ArtistStatus } from "@/types";
import { ARTIST_STATUSES } from "@/types";

interface ArtistTableProps {
  artists: Artist[];
  onEnrich: (id: string) => void;
  onEmail: (artist: Artist) => void;
  onStatusChange: (id: string, status: ArtistStatus) => void;
  onSelect: (artist: Artist) => void;
  onPollstarLookup: (id: string) => void;
  onDelete: (id: string) => void;
  onToggleFlag: (id: string, flagged: boolean) => void;
  enrichingIds: Set<string>;
  lookingUpIds: Set<string>;
  selectedIds: Set<string>;
  onSelectionChange: (ids: Set<string>) => void;
  selectable?: boolean;
  selectAllFilter?: (artist: Artist) => boolean;
  title?: string;
}

type SortField = "name" | "monthly_listeners" | "score" | "status" | "created_at";

export default function ArtistTable({
  artists,
  onEnrich,
  onEmail,
  onStatusChange,
  onSelect,
  onPollstarLookup,
  onDelete,
  onToggleFlag,
  enrichingIds,
  lookingUpIds,
  selectedIds,
  onSelectionChange,
  selectable = true,
  selectAllFilter,
  title,
}: ArtistTableProps) {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<ArtistStatus | "all">("all");
  const [sortField, setSortField] = useState<SortField>("score");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  const filtered = artists
    .filter((a) => {
      const matchesSearch =
        a.name.toLowerCase().includes(search.toLowerCase()) ||
        a.genres?.some((g) => g.toLowerCase().includes(search.toLowerCase()));
      const matchesStatus = statusFilter === "all" || a.status === statusFilter;
      return matchesSearch && matchesStatus;
    })
    .sort((a, b) => {
      // Flagged artists always sort to the top
      if (a.flagged !== b.flagged) return a.flagged ? -1 : 1;
      const dir = sortDir === "asc" ? 1 : -1;
      if (sortField === "name") return a.name.localeCompare(b.name) * dir;
      if (sortField === "monthly_listeners")
        return ((a.monthly_listeners || 0) - (b.monthly_listeners || 0)) * dir;
      if (sortField === "score") return (a.score - b.score) * dir;
      if (sortField === "created_at")
        return (new Date(a.created_at).getTime() - new Date(b.created_at).getTime()) * dir;
      return 0;
    });

  function toggleSort(field: SortField) {
    if (sortField === field) {
      setSortDir(sortDir === "asc" ? "desc" : "asc");
    } else {
      setSortField(field);
      setSortDir("desc");
    }
  }

  const SortIcon = ({ field }: { field: SortField }) => {
    if (sortField !== field) return null;
    return sortDir === "asc" ? (
      <ChevronUp className="w-3 h-3" />
    ) : (
      <ChevronDown className="w-3 h-3" />
    );
  };

  return (
    <div>
      {title && (
        <h3 className="text-sm font-semibold text-gray-300 uppercase tracking-wider mb-3">{title}</h3>
      )}
      <div className="flex items-center gap-3 mb-4">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search artists or genres..."
            className="w-full bg-[var(--background)] border border-[var(--border)] rounded-lg pl-9 pr-3 py-2 text-sm text-white placeholder:text-gray-500"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as ArtistStatus | "all")}
          className="bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white"
        >
          <option value="all">All Status</option>
          {ARTIST_STATUSES.map((s) => (
            <option key={s.value} value={s.value}>{s.label}</option>
          ))}
        </select>
      </div>

      <div className="rounded-xl border border-[var(--border)] overflow-hidden">
        <table className="w-full">
          <thead>
            <tr className="bg-[var(--background)] text-xs text-gray-400 uppercase tracking-wider">
              {selectable && (() => {
                const autoSelectable = selectAllFilter ? filtered.filter(selectAllFilter) : filtered;
                return (
                  <th className="px-4 py-3 w-10">
                    <input
                      type="checkbox"
                      checked={autoSelectable.length > 0 && autoSelectable.every((a) => selectedIds.has(a.id))}
                      onChange={(e) => {
                        const next = new Set(selectedIds);
                        if (e.target.checked) {
                          autoSelectable.forEach((a) => next.add(a.id));
                        } else {
                          filtered.forEach((a) => next.delete(a.id));
                        }
                        onSelectionChange(next);
                      }}
                      className="accent-[var(--accent)] w-4 h-4 cursor-pointer"
                    />
                  </th>
                );
              })()}
              <th
                className="text-left px-4 py-3 cursor-pointer hover:text-white"
                onClick={() => toggleSort("name")}
              >
                <span className="flex items-center gap-1">Artist <SortIcon field="name" /></span>
              </th>
              <th
                className="text-left px-4 py-3 cursor-pointer hover:text-white"
                onClick={() => toggleSort("monthly_listeners")}
              >
                <span className="flex items-center gap-1">Listeners <SortIcon field="monthly_listeners" /></span>
              </th>
              <th className="text-left px-4 py-3">Genres</th>
              <th
                className="text-left px-4 py-3 cursor-pointer hover:text-white"
                onClick={() => toggleSort("score")}
              >
                <span className="flex items-center gap-1">Score <SortIcon field="score" /></span>
              </th>
              <th className="text-left px-4 py-3">Status</th>
              <th className="text-left px-4 py-3">Deals</th>
              <th className="text-right px-4 py-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-12 text-center text-gray-500">
                  {artists.length === 0
                    ? "No artists yet. Import a CSV or add one manually."
                    : "No artists match your search."}
                </td>
              </tr>
            ) : (
              filtered.map((artist) => (
                <tr
                  key={artist.id}
                  className={`border-t border-[var(--border)] hover:bg-white/[0.02] transition-colors ${artist.flagged ? "bg-amber-500/[0.04]" : ""}`}
                >
                  {selectable && (
                    <td className="px-4 py-3 w-10">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(artist.id)}
                        onChange={(e) => {
                          const next = new Set(selectedIds);
                          if (e.target.checked) next.add(artist.id);
                          else next.delete(artist.id);
                          onSelectionChange(next);
                        }}
                        className="accent-[var(--accent)] w-4 h-4 cursor-pointer"
                      />
                    </td>
                  )}
                  <td className="px-4 py-3">
                    <button
                      onClick={() => onSelect(artist)}
                      className="flex items-center gap-3 text-left hover:text-[var(--accent)] transition-colors"
                    >
                      {artist.image_url ? (
                        <img
                          src={artist.image_url}
                          alt={artist.name}
                          className="w-8 h-8 rounded-full object-cover"
                        />
                      ) : (
                        <div className="w-8 h-8 rounded-full bg-[var(--border)] flex items-center justify-center text-xs font-medium">
                          {artist.name.charAt(0)}
                        </div>
                      )}
                      <div>
                        <div className="flex items-center gap-1.5">
                          <p className="font-medium text-sm">{artist.name}</p>
                          {artist.flagged && (
                            <span title={artist.flag_reason || "Flagged for review"} className="flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full bg-amber-400/10 text-amber-400 shrink-0">
                              <AlertTriangle className="w-3 h-3" />
                              Flagged
                            </span>
                          )}
                        </div>
                        {artist.flagged && artist.flag_reason ? (
                          <p className="text-xs text-amber-400/70">{artist.flag_reason}</p>
                        ) : artist.spotify_url ? (
                          <p className="text-xs text-green-500">Spotify linked</p>
                        ) : null}
                      </div>
                    </button>
                  </td>
                  <td className="px-4 py-3 text-sm">
                    <div className="flex items-center gap-2">
                      <span>{artist.monthly_listeners ? artist.monthly_listeners.toLocaleString() : "—"}</span>
                      {artist.tier && artist.tier !== "below" && (
                        <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${
                          artist.tier === "big" ? "bg-purple-400/15 text-purple-300"
                          : artist.tier === "dub" ? "bg-cyan-400/15 text-cyan-300"
                          : "bg-gray-400/15 text-gray-300"
                        }`}>{artist.tier}</span>
                      )}
                      {artist.tier === "below" && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-red-400/15 text-red-300">below 40k</span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1">
                      {(artist.genres || []).slice(0, 2).map((g) => (
                        <span key={g} className="text-xs px-2 py-0.5 bg-white/5 rounded-full text-gray-400">
                          {g}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <ScoreBadge score={artist.score} />
                  </td>
                  <td className="px-4 py-3">
                    <select
                      value={artist.status}
                      onChange={(e) => onStatusChange(artist.id, e.target.value as ArtistStatus)}
                      className="bg-transparent border border-[var(--border)] rounded px-2 py-1 text-xs text-white"
                    >
                      {ARTIST_STATUSES.map((s) => (
                        <option key={s.value} value={s.value}>{s.label}</option>
                      ))}
                    </select>
                  </td>
                  <td className="px-4 py-3 text-xs">
                    <div className="flex flex-col gap-1">
                      <span className={artist.has_sync ? "text-red-400" : "text-green-400"}>
                        {artist.has_sync ? "Sync" : "No Sync"}
                      </span>
                      <span className="flex items-center gap-1">
                        <span
                          className={
                            artist.publishing_status === "verified_none" ? "text-green-400"
                            : artist.publishing_status === "has_deal" ? "text-red-400"
                            : "text-yellow-400"
                          }
                          title={artist.publishing_evidence || "publishing not yet verified"}
                        >
                          {artist.publishing_status === "verified_none" ? "Unsigned"
                            : artist.publishing_status === "has_deal" ? "Signed"
                            : "Pub?"}
                        </span>
                        <a
                          href={`https://www.ascap.com/repertory#/ace/search/writer/${encodeURIComponent(artist.name)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-gray-500 hover:text-gray-300 underline"
                          title="Verify publishing on Songview (ASCAP/BMI) — the authoritative source"
                        >
                          verify
                        </a>
                      </span>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center justify-end gap-1">
                      {!artist.manager_email && (
                        <button
                          onClick={() => onPollstarLookup(artist.id)}
                          disabled={lookingUpIds.has(artist.id)}
                          title="Find contacts"
                          className="p-1.5 text-gray-400 hover:text-purple-400 hover:bg-purple-400/10 rounded-lg transition-colors disabled:opacity-50"
                        >
                          <BookOpen className={`w-4 h-4 ${lookingUpIds.has(artist.id) ? "animate-pulse" : ""}`} />
                        </button>
                      )}
                      {!artist.spotify_id && (
                        <button
                          onClick={() => onEnrich(artist.id)}
                          disabled={enrichingIds.has(artist.id)}
                          title="Enrich with Spotify data"
                          className="p-1.5 text-gray-400 hover:text-green-400 hover:bg-green-400/10 rounded-lg transition-colors disabled:opacity-50"
                        >
                          <Sparkles className="w-4 h-4" />
                        </button>
                      )}
                      {artist.spotify_url && (
                        <a
                          href={artist.spotify_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          title="Open on Spotify"
                          className="p-1.5 text-gray-400 hover:text-green-400 hover:bg-green-400/10 rounded-lg transition-colors"
                        >
                          <ExternalLink className="w-4 h-4" />
                        </a>
                      )}
                      {(artist.email || artist.manager_email) && (
                        artist.flagged ? (
                          <span
                            title="Unflag this artist before sending email"
                            className="p-1.5 text-amber-400/40 cursor-not-allowed"
                          >
                            <Send className="w-4 h-4" />
                          </span>
                        ) : (
                          <button
                            onClick={() => onEmail(artist)}
                            title="Send email"
                            className="p-1.5 text-gray-400 hover:text-[var(--accent)] hover:bg-[var(--accent)]/10 rounded-lg transition-colors"
                          >
                            <Send className="w-4 h-4" />
                          </button>
                        )
                      )}
                      {artist.flagged ? (
                        <button
                          onClick={() => onToggleFlag(artist.id, false)}
                          title="Unflag — allow email sends"
                          className="p-1.5 text-amber-400 hover:text-green-400 hover:bg-green-400/10 rounded-lg transition-colors"
                        >
                          <AlertTriangle className="w-4 h-4" />
                        </button>
                      ) : (
                        <button
                          onClick={() => onToggleFlag(artist.id, true)}
                          title="Flag — block email sends"
                          className="p-1.5 text-gray-400 hover:text-amber-400 hover:bg-amber-400/10 rounded-lg transition-colors"
                        >
                          <AlertTriangle className="w-4 h-4" />
                        </button>
                      )}
                      <button
                        onClick={() => {
                          if (confirm(`Delete ${artist.name}? This cannot be undone.`)) {
                            onDelete(artist.id);
                          }
                        }}
                        title="Delete artist"
                        className="p-1.5 text-gray-400 hover:text-red-400 hover:bg-red-400/10 rounded-lg transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <p className="text-xs text-gray-500 mt-3 text-right">
        {filtered.length} of {artists.length} artists
      </p>
    </div>
  );
}
