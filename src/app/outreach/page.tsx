"use client";

import { useEffect, useState, useCallback } from "react";
import { Send, Mail, Eye, MessageSquare, AlertCircle, RefreshCw, Plus, X, Trash2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { personalizeTemplate } from "@/lib/template-utils";
import type { Artist, EmailTemplate, Outreach, OutreachStatus } from "@/types";

const STATUS_CONFIG: Record<OutreachStatus, { label: string; color: string; icon: typeof Send }> = {
  draft: { label: "Draft", color: "text-gray-400", icon: Mail },
  sent: { label: "Sent", color: "text-blue-400", icon: Send },
  opened: { label: "Opened", color: "text-yellow-400", icon: Eye },
  responded: { label: "Responded", color: "text-green-400", icon: MessageSquare },
  bounced: { label: "Bounced", color: "text-red-400", icon: AlertCircle },
};

export default function OutreachPage() {
  const [outreach, setOutreach] = useState<Outreach[]>([]);
  const [artists, setArtists] = useState<Artist[]>([]);
  const [templates, setTemplates] = useState<EmailTemplate[]>([]);
  const [filter, setFilter] = useState<OutreachStatus | "all">("all");
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);

  // New outreach composer state
  const [showComposer, setShowComposer] = useState(false);
  const [selectedArtistId, setSelectedArtistId] = useState("");
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [toEmail, setToEmail] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const loadOutreach = useCallback(async () => {
    const { data } = await supabase
      .from("outreach")
      .select("*, artist:artists(*)")
      .order("created_at", { ascending: false });
    setOutreach(data || []);
    setLoading(false);
  }, []);

  useEffect(() => {
    loadOutreach();
    supabase.from("artists").select("*").order("name").then(({ data }) => setArtists(data || []));
    supabase.from("templates").select("*").order("created_at").then(({ data }) => setTemplates(data || []));
  }, [loadOutreach]);

  // When artist selection changes, fill email
  useEffect(() => {
    if (selectedArtistId) {
      const artist = artists.find((a) => a.id === selectedArtistId);
      if (artist) {
        setToEmail(artist.manager_email || artist.email || "");
      }
    }
  }, [selectedArtistId, artists]);

  // When template or artist changes, personalize
  useEffect(() => {
    if (selectedTemplateId && selectedArtistId) {
      const tmpl = templates.find((t) => t.id === selectedTemplateId);
      const artist = artists.find((a) => a.id === selectedArtistId);
      if (tmpl && artist) {
        const stored = typeof window !== "undefined" ? localStorage.getItem("voyager_settings") : null;
        const settings = stored ? JSON.parse(stored) : {};
        const vars: Record<string, string> = {
          artist_name: artist.name,
          top_song: artist.top_tracks?.[0]?.name || "",
          genre: artist.genres?.[0] || "",
          listeners: artist.monthly_listeners?.toLocaleString() || "a growing number of",
          form_link: settings.form_link || "https://example.com/your-form",
          sender_name: settings.sender_name || "Jacob Ribbe",
          sender_email: settings.sender_email || "you@example.com",
          sender_phone: settings.sender_phone || "+1 000-000-0000",
        };
        setSubject(personalizeTemplate(tmpl.subject, vars));
        setBody(personalizeTemplate(tmpl.body, vars));
      }
    }
  }, [selectedTemplateId, selectedArtistId, templates, artists]);

  async function handleSend() {
    if (!toEmail || !subject || !body || !selectedArtistId) return;
    setSending(true);
    setSendError(null);

    const stored = typeof window !== "undefined" ? localStorage.getItem("voyager_settings") : null;
    const settings = stored ? JSON.parse(stored) : {};
    const senderVars = {
      sender_name: settings.sender_name || "Jacob Ribbe",
      sender_email: settings.sender_email || "you@example.com",
      sender_phone: settings.sender_phone || "+1 000-000-0000",
      form_link: settings.form_link || "https://example.com/your-form",
    };

    try {
      const res = await fetch("/api/email/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          artistId: selectedArtistId,
          toEmail,
          subject,
          body,
          templateId: selectedTemplateId || null,
          senderVars,
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Send failed" }));
        throw new Error(data.error || "Failed to send");
      }

      setShowComposer(false);
      setSelectedArtistId("");
      setSelectedTemplateId("");
      setToEmail("");
      setSubject("");
      setBody("");
      loadOutreach();
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "Failed to send");
    } finally {
      setSending(false);
    }
  }

  async function updateStatus(id: string, status: OutreachStatus) {
    const updates: Record<string, string> = { status };
    if (status === "responded") updates.responded_at = new Date().toISOString();
    if (status === "opened") updates.opened_at = new Date().toISOString();

    await supabase.from("outreach").update(updates).eq("id", id);

    if (status === "responded") {
      const item = outreach.find((o) => o.id === id);
      if (item) {
        await supabase.from("artists").update({ status: "responded" }).eq("id", item.artist_id);
        await supabase.from("activity_log").insert({
          artist_id: item.artist_id,
          action: "Artist responded to outreach",
        });
      }
    }
    loadOutreach();
  }

  async function deleteOutreach(id: string) {
    if (!confirm("Delete this outreach record?")) return;
    await supabase.from("outreach").delete().eq("id", id);
    loadOutreach();
  }

  async function deleteAll() {
    if (!confirm(`Delete all ${outreach.length} outreach records? This cannot be undone.`)) return;
    await supabase.from("outreach").delete().neq("id", "");
    loadOutreach();
  }

  const filtered = filter === "all" ? outreach : outreach.filter((o) => o.status === filter);

  const counts = outreach.reduce(
    (acc, o) => ({ ...acc, [o.status]: (acc[o.status] || 0) + 1 }),
    {} as Record<string, number>
  );

  // Artists that have an email and are eligible for outreach
  const sendableArtists = artists.filter((a) => a.email || a.manager_email);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-[60vh]">
        <div className="text-gray-500">Loading outreach...</div>
      </div>
    );
  }

  return (
    <div className="max-w-6xl">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold">Outreach</h1>
          <p className="text-gray-400 text-sm mt-1">Track email campaigns and responses</p>
        </div>
        <div className="flex gap-2">
          {outreach.length > 0 && (
            <button
              onClick={deleteAll}
              className="flex items-center gap-2 px-4 py-2 border border-red-500/30 rounded-lg text-sm text-red-400 hover:text-red-300 hover:bg-red-500/10 transition-colors"
            >
              <Trash2 className="w-4 h-4" />
              Delete All
            </button>
          )}
          <button
            onClick={async () => {
              setChecking(true);
              try {
                const res = await fetch("/api/email/check-replies", { method: "POST" });
                const data = await res.json();
                if (data.found > 0) loadOutreach();
              } finally {
                setChecking(false);
              }
            }}
            disabled={checking}
            className="flex items-center gap-2 px-4 py-2 border border-[var(--border)] rounded-lg text-sm text-gray-300 hover:text-white hover:bg-white/5 transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${checking ? "animate-spin" : ""}`} />
            {checking ? "Checking..." : "Check Replies"}
          </button>
          <button
            onClick={() => setShowComposer(!showComposer)}
            className="flex items-center gap-2 px-4 py-2 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white rounded-lg text-sm font-medium transition-colors"
          >
            <Plus className="w-4 h-4" />
            New Outreach
          </button>
        </div>
      </div>

      {/* Composer */}
      {showComposer && (
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-5 mb-6">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-semibold">New Outreach</h3>
            <button onClick={() => setShowComposer(false)} className="text-gray-400 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-gray-400 mb-1 block">Artist</label>
                <select
                  value={selectedArtistId}
                  onChange={(e) => setSelectedArtistId(e.target.value)}
                  className="w-full bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white"
                >
                  <option value="">— Select an artist —</option>
                  {sendableArtists.map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs text-gray-400 mb-1 block">Template</label>
                <select
                  value={selectedTemplateId}
                  onChange={(e) => setSelectedTemplateId(e.target.value)}
                  className="w-full bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white"
                >
                  <option value="">— Custom email —</option>
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-gray-400 mb-1 block">To</label>
                <input
                  type="email"
                  value={toEmail}
                  onChange={(e) => setToEmail(e.target.value)}
                  placeholder="artist@email.com"
                  className="w-full bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white"
                />
              </div>
              <div>
                <label className="text-xs text-gray-400 mb-1 block">Subject</label>
                <input
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="Subject line"
                  className="w-full bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white"
                />
              </div>
            </div>

            <div>
              <label className="text-xs text-gray-400 mb-1 block">Body</label>
              <textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                rows={8}
                className="w-full bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white resize-y"
              />
            </div>

            {sendError && (
              <div className="bg-red-500/10 border border-red-500/30 rounded-lg px-4 py-2 text-sm text-red-400">
                {sendError}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowComposer(false)}
                className="px-4 py-2 text-sm text-gray-400 hover:text-white"
              >
                Cancel
              </button>
              <button
                onClick={handleSend}
                disabled={!selectedArtistId || !toEmail || !subject || !body || sending}
                className="flex items-center gap-2 px-5 py-2 bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white rounded-lg text-sm font-medium transition-colors"
              >
                <Send className="w-4 h-4" />
                {sending ? "Sending..." : "Send"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Status summary */}
      <div className="grid grid-cols-5 gap-3 mb-6">
        {(Object.entries(STATUS_CONFIG) as [OutreachStatus, typeof STATUS_CONFIG[OutreachStatus]][]).map(
          ([key, { label, color, icon: Icon }]) => (
            <button
              key={key}
              onClick={() => setFilter(filter === key ? "all" : key)}
              className={`bg-[var(--card)] border rounded-xl p-4 text-left transition-colors ${
                filter === key ? "border-[var(--accent)]" : "border-[var(--border)] hover:border-gray-600"
              }`}
            >
              <Icon className={`w-5 h-5 ${color} mb-2`} />
              <p className="text-xl font-bold">{counts[key] || 0}</p>
              <p className="text-xs text-gray-500">{label}</p>
            </button>
          )
        )}
      </div>

      {/* Outreach list */}
      <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-12 text-center text-gray-500">
            {outreach.length === 0
              ? "No emails sent yet. Click \"New Outreach\" to get started!"
              : "No emails match this filter."}
          </div>
        ) : (
          <table className="w-full">
            <thead>
              <tr className="bg-[var(--background)] text-xs text-gray-400 uppercase tracking-wider">
                <th className="text-left px-4 py-3">Artist</th>
                <th className="text-left px-4 py-3">Subject</th>
                <th className="text-left px-4 py-3">Sent To</th>
                <th className="text-left px-4 py-3">Date</th>
                <th className="text-left px-4 py-3">Status</th>
                <th className="text-right px-4 py-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((item) => {
                const config = STATUS_CONFIG[item.status];
                return (
                  <tr key={item.id} className="border-t border-[var(--border)] hover:bg-white/[0.02]">
                    <td className="px-4 py-3 text-sm font-medium">
                      {item.artist?.name || "Unknown"}
                    </td>
                    <td className="px-4 py-3 text-sm text-gray-400 max-w-xs truncate">
                      {item.subject}
                    </td>
                    <td className="px-4 py-3 text-sm text-gray-400">{item.to_email}</td>
                    <td className="px-4 py-3 text-sm text-gray-500">
                      {item.sent_at
                        ? new Date(item.sent_at).toLocaleDateString()
                        : "—"}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`text-xs font-medium ${config.color}`}>
                        {config.label}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex items-center justify-end gap-2">
                        <select
                          value={item.status}
                          onChange={(e) => updateStatus(item.id, e.target.value as OutreachStatus)}
                          className="bg-transparent border border-[var(--border)] rounded px-2 py-1 text-xs text-white"
                        >
                          {Object.entries(STATUS_CONFIG).map(([key, { label }]) => (
                            <option key={key} value={key}>{label}</option>
                          ))}
                        </select>
                        <button
                          onClick={() => deleteOutreach(item.id)}
                          title="Delete"
                          className="p-1 text-gray-500 hover:text-red-400 transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
