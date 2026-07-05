"use client";

import { useState, useEffect } from "react";
import { X, Send, Eye } from "lucide-react";
import { personalizeTemplate } from "@/lib/template-utils";
import type { Artist, EmailTemplate } from "@/types";

interface EmailComposerProps {
  open: boolean;
  onClose: () => void;
  artist: Artist | null;
  templates: EmailTemplate[];
  onSend: (artistId: string, toEmail: string, subject: string, body: string, templateId: string | null, senderVars?: Record<string, string>) => void;
}

export default function EmailComposer({ open, onClose, artist, templates, onSend }: EmailComposerProps) {
  const [selectedTemplate, setSelectedTemplate] = useState<string>("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [toEmail, setToEmail] = useState("");
  const [preview, setPreview] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (artist) {
      setToEmail(artist.manager_email || artist.email || "");
    }
  }, [artist]);

  useEffect(() => {
    if (selectedTemplate && artist) {
      const tmpl = templates.find((t) => t.id === selectedTemplate);
      if (tmpl) {
        // Read sender settings from localStorage (set in Settings page)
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
  }, [selectedTemplate, artist, templates]);

  if (!open || !artist) return null;

  async function handleSend() {
    if (!toEmail || !subject || !body) return;
    setSending(true);
    setError(null);
    try {
      const stored = typeof window !== "undefined" ? localStorage.getItem("voyager_settings") : null;
      const settings = stored ? JSON.parse(stored) : {};
      const sVars = {
        sender_name: settings.sender_name || "Jacob Ribbe",
        sender_email: settings.sender_email || "you@example.com",
        sender_phone: settings.sender_phone || "+1 000-000-0000",
        form_link: settings.form_link || "https://example.com/your-form",
      };
      await onSend(artist!.id, toEmail, subject, body, selectedTemplate || null, sVars);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send email");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
      <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl w-full max-w-2xl max-h-[85vh] flex flex-col">
        <div className="flex items-center justify-between p-5 border-b border-[var(--border)]">
          <div>
            <h2 className="text-lg font-semibold">Send Email</h2>
            <p className="text-sm text-gray-400">to {artist.name}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-white">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 flex-1 overflow-y-auto space-y-4">
          <div>
            <label className="text-xs text-gray-400 mb-1 block">Template</label>
            <select
              value={selectedTemplate}
              onChange={(e) => setSelectedTemplate(e.target.value)}
              className="w-full bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white"
            >
              <option value="">— Custom email —</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          </div>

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
              placeholder="Sync opportunity for..."
              className="w-full bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs text-gray-400">Body</label>
              <button
                onClick={() => setPreview(!preview)}
                className="text-xs text-[var(--accent)] hover:underline flex items-center gap-1"
              >
                <Eye className="w-3 h-3" />
                {preview ? "Edit" : "Preview"}
              </button>
            </div>
            {preview ? (
              <div className="bg-white text-gray-900 rounded-lg p-4 text-sm leading-relaxed min-h-[200px] whitespace-pre-wrap">
                {body}
              </div>
            ) : (
              <textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                rows={10}
                className="w-full bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white resize-y"
              />
            )}
          </div>
        </div>

        <div className="p-5 border-t border-[var(--border)] space-y-3">
          {error && (
            <div className="bg-red-500/10 border border-red-500/30 rounded-lg px-4 py-2 text-sm text-red-400">
              {error}
            </div>
          )}
          <div className="flex justify-end gap-3">
          <button
            onClick={onClose}
            className="px-4 py-2 text-sm text-gray-400 hover:text-white"
          >
            Cancel
          </button>
          <button
            onClick={handleSend}
            disabled={!toEmail || !subject || !body || sending}
            className="px-5 py-2 bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-lg text-sm font-medium transition-colors flex items-center gap-2"
          >
            <Send className="w-4 h-4" />
            {sending ? "Sending..." : "Send Email"}
          </button>
          </div>
        </div>
      </div>
    </div>
  );
}
