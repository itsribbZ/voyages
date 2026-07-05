"use client";

import { useEffect, useState, useCallback } from "react";
import { Plus, Upload, RefreshCw, Send, Trash2, Radar } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { calculateScore } from "@/lib/scoring";
import ArtistTable from "@/components/ArtistTable";
import ImportModal, { type ImportedArtist } from "@/components/ImportModal";
import EmailComposer from "@/components/EmailComposer";
import BulkEmailModal from "@/components/BulkEmailModal";
import ContactFinderModal from "@/components/ContactFinderModal";
import SpotifyScannerModal from "@/components/SpotifyScannerModal";
import type { Artist, ArtistStatus, EmailTemplate } from "@/types";

// Artists we've contacted or beyond are protected from bulk delete
const PROTECTED_STATUSES = ["contacted", "responded", "negotiating", "signed", "passed"];

export default function ArtistsPage() {
  const [artists, setArtists] = useState<Artist[]>([]);
  const [templates, setTemplates] = useState<EmailTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [showImport, setShowImport] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [emailTarget, setEmailTarget] = useState<Artist | null>(null);
  const [enrichingIds, setEnrichingIds] = useState<Set<string>>(new Set());
  const lookingUpIds = new Set<string>(); // Contact finder uses modal, not inline loading
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [contactedSelectedIds, setContactedSelectedIds] = useState<Set<string>>(new Set());
  const [showBulkEmail, setShowBulkEmail] = useState(false);
  const [contactTarget, setContactTarget] = useState<Artist | null>(null);
  const [showScanner, setShowScanner] = useState(false);
  const [enrichProgress, setEnrichProgress] = useState<{ current: number; total: number; name: string } | null>(null);

  // Add form state
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newSpotify, setNewSpotify] = useState("");
  const [newListeners, setNewListeners] = useState("");

  const loadArtists = useCallback(async () => {
    const { data } = await supabase.from("artists").select("*").order("created_at", { ascending: false });
    setArtists(data || []);
    setLoading(false);
  }, []);

  useEffect(() => {
    loadArtists();
    supabase.from("templates").select("*").order("created_at").then(({ data }) => {
      setTemplates(data || []);
    });
  }, [loadArtists]);

  async function handleImport(imported: ImportedArtist[]) {
    const rows = imported.map((a) => ({
      name: a.name,
      email: a.email || null,
      manager_name: a.manager_name || null,
      manager_email: a.manager_email || null,
      spotify_url: a.spotify_url || null,
      monthly_listeners: a.monthly_listeners || null,
      genres: a.genres ? a.genres.split(",").map((g) => g.trim()) : [],
      notes: a.notes || null,
      flagged: a.flagged || false,
      flag_reason: a.flag_reason || null,
      has_publishing: false,
      has_sync: false,
      score: calculateScore({
        monthly_listeners: a.monthly_listeners || null,
        publishing_status: "unknown",
        genres: a.genres ? a.genres.split(",").map((g) => g.trim()) : [],
      }),
    }));

    const { data: inserted, error } = await supabase.from("artists").insert(rows).select("id, name");
    if (!error && inserted) {
      // Log activity with real artist IDs
      await supabase.from("activity_log").insert(
        inserted.map((a) => ({
          artist_id: a.id,
          action: "Imported artist",
          details: a.name,
        }))
      );
      loadArtists();
    }
  }

  async function handleAddManual() {
    if (!newName.trim()) return;
    const genres: string[] = [];
    const score = calculateScore({
      monthly_listeners: parseInt(newListeners, 10) || null,
      publishing_status: "unknown",
      genres,
    });

    const { error } = await supabase.from("artists").insert({
      name: newName.trim(),
      email: newEmail.trim() || null,
      spotify_url: newSpotify.trim() || null,
      monthly_listeners: parseInt(newListeners) || null,
      genres,
      has_publishing: false,
      has_sync: false,
      score,
    });

    if (!error) {
      setNewName("");
      setNewEmail("");
      setNewSpotify("");
      setNewListeners("");
      setShowAddForm(false);
      loadArtists();
    }
  }

  async function handleEnrich(id: string) {
    const artist = artists.find((a) => a.id === id);
    if (!artist) return;

    setEnrichingIds((prev) => new Set(prev).add(id));
    try {
      const res = await fetch("/api/spotify/enrich", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ artistId: id, artistName: artist.name, spotifyUrl: artist.spotify_url }),
      });

      if (res.ok) {
        loadArtists();
      }
    } finally {
      setEnrichingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }

  async function handleStatusChange(id: string, status: ArtistStatus) {
    await supabase.from("artists").update({ status, updated_at: new Date().toISOString() }).eq("id", id);
    const artist = artists.find((a) => a.id === id);
    if (artist) {
      await supabase.from("activity_log").insert({
        artist_id: id,
        action: `Status changed to ${status}`,
      });
    }
    loadArtists();
  }

  async function handleSendEmail(artistId: string, toEmail: string, subject: string, body: string, templateId: string | null, senderVars?: Record<string, string>) {
    const res = await fetch("/api/email/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ artistId, toEmail, subject, body, templateId, senderVars }),
    });

    if (!res.ok) {
      const data = await res.json().catch(() => ({ error: "Send failed" }));
      throw new Error(data.error || "Failed to send email");
    }

    // Don't update status client-side — API handles it with downgrade protection
    loadArtists();
  }

  async function handleDelete(id: string) {
    const artist = artists.find((a) => a.id === id);
    if (artist && PROTECTED_STATUSES.includes(artist.status)) {
      if (!confirm(`${artist.name} is in "${artist.status}" status — they responded or progressed further. Are you sure you want to delete them?`)) return;
    }
    await supabase.from("activity_log").delete().eq("artist_id", id);
    await supabase.from("outreach").delete().eq("artist_id", id);
    const { error } = await supabase.from("artists").delete().eq("id", id);
    if (error) {
      alert(`Failed to delete ${artist?.name}: ${error.message}`);
      console.error("Delete error:", error);
    }
    loadArtists();
  }

  async function batchDeleteArtists(ids: string[]) {
    // Batch in chunks of 100 to stay within URL limits
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      await supabase.from("activity_log").delete().in("artist_id", chunk);
      await supabase.from("outreach").delete().in("artist_id", chunk);
      const { error } = await supabase.from("artists").delete().in("id", chunk);
      if (error) throw error;
    }
  }

  async function handleDeleteSelected() {
    const selected = artists.filter((a) => selectedIds.has(a.id));
    const deletable = selected.filter((a) => !PROTECTED_STATUSES.includes(a.status));
    const protected_ = selected.filter((a) => PROTECTED_STATUSES.includes(a.status));

    if (deletable.length === 0) {
      alert(`All ${protected_.length} selected artist(s) are in protected status (responded/negotiating/signed/passed) and cannot be bulk deleted.`);
      return;
    }

    const msg = protected_.length > 0
      ? `Delete ${deletable.length} artist(s)? ${protected_.length} protected artist(s) will be skipped.`
      : `Delete ${deletable.length} selected artist(s)? This cannot be undone.`;

    if (!confirm(msg)) return;

    try {
      await batchDeleteArtists(deletable.map((a) => a.id));
      alert(`Deleted ${deletable.length} artist(s).`);
    } catch (err) {
      console.error("Batch delete failed:", err);
      alert(`Delete failed: ${err instanceof Error ? err.message : "Unknown error"}`);
    }

    setSelectedIds(new Set());
    loadArtists();
  }

  async function handleDeleteAll() {
    const deletable = artists.filter((a) => !PROTECTED_STATUSES.includes(a.status));
    const protected_ = artists.filter((a) => PROTECTED_STATUSES.includes(a.status));

    if (deletable.length === 0) {
      alert("No artists to delete. All are in protected status (responded/negotiating/signed/passed).");
      return;
    }

    const msg = protected_.length > 0
      ? `Delete ALL ${deletable.length} artist(s)?\n\n${protected_.length} protected artist(s) will be kept (responded or further).\n\nThis cannot be undone.`
      : `Delete ALL ${deletable.length} artist(s)?\n\nThis cannot be undone.`;

    if (!confirm(msg)) return;

    try {
      await batchDeleteArtists(deletable.map((a) => a.id));
      alert(`Deleted ${deletable.length} artist(s).${protected_.length > 0 ? ` ${protected_.length} protected kept.` : ""}`);
    } catch (err) {
      console.error("Batch delete failed:", err);
      alert(`Delete failed: ${err instanceof Error ? err.message : "Unknown error"}`);
    }

    setSelectedIds(new Set());
    loadArtists();
  }

  async function handleToggleFlag(id: string, flagged: boolean) {
    await supabase.from("artists").update({
      flagged,
      flag_reason: flagged ? "Manually flagged" : null,
      updated_at: new Date().toISOString(),
    }).eq("id", id);

    const artist = artists.find((a) => a.id === id);
    if (artist) {
      await supabase.from("activity_log").insert({
        artist_id: id,
        action: flagged ? "Artist flagged" : "Artist unflagged",
        details: flagged ? "Email sends blocked" : "Email sends enabled",
      });
    }
    loadArtists();
  }

  function handleFindContact(id: string) {
    const artist = artists.find((a) => a.id === id);
    if (artist) setContactTarget(artist);
  }

  async function handleBulkEnrich() {
    const selected = artists.filter((a) => selectedIds.has(a.id) || contactedSelectedIds.has(a.id));
    const pool = selected.length > 0 ? selected : artists;
    // Always include all artists — contact finder now re-scans even if email
    // exists (API guards against overwriting manually verified contacts)
    const targets = pool.filter((a) => !a.spotify_id || true);
    if (targets.length === 0) return;

    for (let i = 0; i < targets.length; i++) {
      const artist = targets[i];
      setEnrichProgress({ current: i + 1, total: targets.length, name: artist.name });

      // Step 1: Spotify enrich (if not already enriched) — retry on rate limit
      if (!artist.spotify_id) {
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const res = await fetch("/api/spotify/enrich", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ artistId: artist.id, artistName: artist.name, spotifyUrl: artist.spotify_url }),
            });
            if (res.status === 429) {
              // Rate limited — wait longer and retry
              await new Promise((r) => setTimeout(r, 5000 * (attempt + 1)));
              continue;
            }
            if (res.ok) loadArtists();
            break;
          } catch {
            break;
          }
        }
        await new Promise((r) => setTimeout(r, 800));
      }

      // Step 2: Contact finder — ALWAYS runs for every artist
      // Re-scans all sources (IG bio, TikTok, Twitter, web search, etc.)
      // API auto-save protects manually verified contacts from overwrite
      try {
        await fetch("/api/contacts/find", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ artistId: artist.id, artistName: artist.name, autoSave: true }),
        });
      } catch {
        // continue to next artist
      }
      await new Promise((r) => setTimeout(r, 800));
    }

    setEnrichProgress(null);
    loadArtists();
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-[60vh]">
        <div className="text-gray-500">Loading artists...</div>
      </div>
    );
  }

  return (
    <div className="max-w-7xl">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold">Artists</h1>
          <p className="text-gray-400 text-sm mt-1">{artists.length} artists in pipeline</p>
        </div>
        <div className="flex gap-2">
          {selectedIds.size > 0 && (
            <>
              <button
                onClick={handleDeleteSelected}
                className="flex items-center gap-2 px-4 py-2 border border-red-500/30 rounded-lg text-sm text-red-400 hover:text-red-300 hover:bg-red-500/10 transition-colors"
              >
                <Trash2 className="w-4 h-4" />
                Delete {selectedIds.size} Selected
              </button>
              <button
                onClick={() => setShowBulkEmail(true)}
                className="flex items-center gap-2 px-4 py-2 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white rounded-lg text-sm font-medium transition-colors"
              >
                <Send className="w-4 h-4" />
                Send to {selectedIds.size} Selected
              </button>
            </>
          )}
          {artists.length > 0 && (
            <button
              onClick={handleDeleteAll}
              className="flex items-center gap-2 px-4 py-2 border border-red-500/30 rounded-lg text-sm text-red-400 hover:text-red-300 hover:bg-red-500/10 transition-colors"
            >
              <Trash2 className="w-4 h-4" />
              Delete All
            </button>
          )}
          {artists.length > 0 && (
            <button
              onClick={handleBulkEnrich}
              disabled={!!enrichProgress}
              className="flex items-center gap-2 px-4 py-2 border border-[var(--border)] rounded-lg text-sm text-gray-300 hover:text-white hover:bg-white/5 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <RefreshCw className={`w-4 h-4 ${enrichProgress ? "animate-spin" : ""}`} />
              {enrichProgress
                ? `${enrichProgress.current}/${enrichProgress.total}`
                : (selectedIds.size + contactedSelectedIds.size) > 0
                  ? `Enrich ${selectedIds.size + contactedSelectedIds.size} Selected`
                  : "Enrich All"}
            </button>
          )}
          <button
            onClick={() => setShowScanner(true)}
            className="flex items-center gap-2 px-4 py-2 border border-green-500/30 rounded-lg text-sm text-green-400 hover:text-green-300 hover:bg-green-500/10 transition-colors"
          >
            <Radar className="w-4 h-4" />
            Scan Spotify
          </button>
          <button
            onClick={() => setShowImport(true)}
            className="flex items-center gap-2 px-4 py-2 border border-[var(--border)] rounded-lg text-sm text-gray-300 hover:text-white hover:bg-white/5 transition-colors"
          >
            <Upload className="w-4 h-4" />
            Import CSV
          </button>
          <button
            onClick={() => setShowAddForm(!showAddForm)}
            className="flex items-center gap-2 px-4 py-2 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white rounded-lg text-sm font-medium transition-colors"
          >
            <Plus className="w-4 h-4" />
            Add Artist
          </button>
        </div>
      </div>

      {enrichProgress && (
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 mb-4">
          <div className="flex items-center justify-between mb-2">
            <p className="text-sm text-white">
              Enriching <span className="font-medium text-green-400">{enrichProgress.name}</span>
            </p>
            <p className="text-xs text-gray-400">{enrichProgress.current} of {enrichProgress.total}</p>
          </div>
          <div className="w-full bg-[var(--background)] rounded-full h-2">
            <div
              className="bg-green-500 h-2 rounded-full transition-all duration-300"
              style={{ width: `${(enrichProgress.current / enrichProgress.total) * 100}%` }}
            />
          </div>
          <p className="text-xs text-gray-500 mt-1.5">
            {Math.round((enrichProgress.current / enrichProgress.total) * 100)}% complete
          </p>
        </div>
      )}

      {showAddForm && (
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-5 mb-6">
          <h3 className="text-sm font-semibold mb-4">Add Artist Manually</h3>
          <div className="grid grid-cols-4 gap-3">
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Artist name *"
              className="bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white"
            />
            <input
              type="email"
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="Email"
              className="bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white"
            />
            <input
              type="text"
              value={newSpotify}
              onChange={(e) => setNewSpotify(e.target.value)}
              placeholder="Spotify URL"
              className="bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white"
            />
            <div className="flex gap-2">
              <input
                type="number"
                value={newListeners}
                onChange={(e) => setNewListeners(e.target.value)}
                placeholder="Monthly listeners"
                className="flex-1 bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white"
              />
              <button
                onClick={handleAddManual}
                disabled={!newName.trim()}
                className="px-4 py-2 bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white rounded-lg text-sm font-medium transition-colors"
              >
                Add
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Pipeline: fresh imports that can be selected/bulk-actioned */}
      {artists.filter((a) => !PROTECTED_STATUSES.includes(a.status)).length > 0 && (
        <ArtistTable
          artists={artists.filter((a) => !PROTECTED_STATUSES.includes(a.status))}
          title={`Pipeline (${artists.filter((a) => !PROTECTED_STATUSES.includes(a.status)).length})`}
          onEnrich={handleEnrich}
          onEmail={setEmailTarget}
          onStatusChange={handleStatusChange}
          onSelect={setEmailTarget}
          onPollstarLookup={handleFindContact}
          onDelete={handleDelete}
          onToggleFlag={handleToggleFlag}
          enrichingIds={enrichingIds}
          lookingUpIds={lookingUpIds}
          selectedIds={selectedIds}
          onSelectionChange={setSelectedIds}
          selectable={true}
        />
      )}

      {/* Contacted & Beyond: select-all only grabs "contacted", further statuses must be picked individually */}
      {artists.filter((a) => PROTECTED_STATUSES.includes(a.status)).length > 0 && (
        <div className="mt-8">
          {contactedSelectedIds.size > 0 && (
            <div className="flex gap-2 mb-3">
              <button
                onClick={() => setShowBulkEmail(true)}
                className="flex items-center gap-2 px-4 py-2 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white rounded-lg text-sm font-medium transition-colors"
              >
                <Send className="w-4 h-4" />
                Send to {contactedSelectedIds.size} Selected
              </button>
            </div>
          )}
          <ArtistTable
            artists={artists.filter((a) => PROTECTED_STATUSES.includes(a.status))}
            title={`Contacted & Beyond (${artists.filter((a) => PROTECTED_STATUSES.includes(a.status)).length})`}
            onEnrich={handleEnrich}
            onEmail={setEmailTarget}
            onStatusChange={handleStatusChange}
            onSelect={setEmailTarget}
            onPollstarLookup={handleFindContact}
            onDelete={handleDelete}
            onToggleFlag={handleToggleFlag}
            enrichingIds={enrichingIds}
            lookingUpIds={lookingUpIds}
            selectedIds={contactedSelectedIds}
            onSelectionChange={setContactedSelectedIds}
            selectable={true}
            selectAllFilter={(a) => a.status === "contacted"}
          />
        </div>
      )}

      <ImportModal
        open={showImport}
        onClose={() => setShowImport(false)}
        onImport={handleImport}
      />

      <EmailComposer
        open={!!emailTarget}
        onClose={() => setEmailTarget(null)}
        artist={emailTarget}
        templates={templates}
        onSend={handleSendEmail}
      />

      <ContactFinderModal
        open={!!contactTarget}
        onClose={() => setContactTarget(null)}
        artist={contactTarget}
        onVerified={loadArtists}
      />

      <SpotifyScannerModal
        open={showScanner}
        onClose={() => setShowScanner(false)}
        onImported={loadArtists}
      />

      <BulkEmailModal
        open={showBulkEmail}
        onClose={() => { setShowBulkEmail(false); setSelectedIds(new Set()); setContactedSelectedIds(new Set()); }}
        artists={artists.filter((a) => selectedIds.has(a.id) || contactedSelectedIds.has(a.id))}
        templates={templates}
        onComplete={() => { loadArtists(); setSelectedIds(new Set()); setContactedSelectedIds(new Set()); }}
      />
    </div>
  );
}
