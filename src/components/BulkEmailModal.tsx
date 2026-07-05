"use client";

import { useState, useEffect } from "react";
import { X, Send, ChevronLeft, ChevronRight, AlertCircle, CheckCircle, Loader2, AlertTriangle, Shield, ShieldAlert } from "lucide-react";
import { personalizeTemplate } from "@/lib/template-utils";
import type { Artist, EmailTemplate } from "@/types";

interface BulkEmailModalProps {
  open: boolean;
  onClose: () => void;
  artists: Artist[];
  templates: EmailTemplate[];
  onComplete: () => void;
}

type SendStatus = "idle" | "sending" | "done";

interface SendResult {
  artistId: string;
  artistName: string;
  success: boolean;
  error?: string;
}

function getSenderVars(): Record<string, string> {
  const stored = typeof window !== "undefined" ? localStorage.getItem("voyager_settings") : null;
  const settings = stored ? JSON.parse(stored) : {};
  return {
    sender_name: settings.sender_name || "Jacob Ribbe",
    sender_email: settings.sender_email || "you@example.com",
    sender_phone: settings.sender_phone || "+1 000-000-0000",
    form_link: settings.form_link || "https://example.com/your-form",
  };
}

function buildVars(artist: Artist): Record<string, string> {
  return {
    artist_name: artist.name,
    top_song: artist.top_tracks?.[0]?.name || "",
    genre: artist.genres?.[0] || "",
    listeners: artist.monthly_listeners?.toLocaleString() || "a growing number of",
    ...getSenderVars(),
  };
}

export default function BulkEmailModal({ open, onClose, artists, templates, onComplete }: BulkEmailModalProps) {
  const [selectedTemplate, setSelectedTemplate] = useState<string>("");
  const [previewIndex, setPreviewIndex] = useState(0);
  const [status, setStatus] = useState<SendStatus>("idle");
  const [results, setResults] = useState<SendResult[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [confirmed, setConfirmed] = useState(false);


  // Split artists into categories
  const flagged = artists.filter((a) => a.flagged);
  const unflagged = artists.filter((a) => !a.flagged);
  const noEmail = unflagged.filter((a) => !a.email && !a.manager_email);
  const hasEmail = unflagged.filter((a) => a.email || a.manager_email);

  // Send to any unflagged artist with an email — relevance scoring handles quality
  const sendable = hasEmail;

  useEffect(() => {
    if (open) {
      setSelectedTemplate("");
      setPreviewIndex(0);
      setStatus("idle");
      setResults([]);
      setCurrentIndex(0);
      setConfirmed(false);
    }
  }, [open]);

  if (!open) return null;

  const template = templates.find((t) => t.id === selectedTemplate);
  const previewArtist = sendable[previewIndex];

  async function handleSendAll() {
    if (!template || sendable.length === 0) return;

    setStatus("sending");
    setResults([]);
    setCurrentIndex(0);

    const newResults: SendResult[] = [];

    for (let i = 0; i < sendable.length; i++) {
      setCurrentIndex(i);
      const artist = sendable[i];
      const toEmail = artist.manager_email || artist.email!;
      const vars = buildVars(artist);
      const subject = personalizeTemplate(template.subject, vars);
      const body = personalizeTemplate(template.body, vars);

      try {
        const res = await fetch("/api/email/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            artistId: artist.id,
            toEmail,
            subject,
            body,
            templateId: template.id,
          }),
        });

        if (res.ok) {
          newResults.push({ artistId: artist.id, artistName: artist.name, success: true });
        } else {
          const data = await res.json();
          newResults.push({ artistId: artist.id, artistName: artist.name, success: false, error: data.error });
        }
      } catch (err) {
        newResults.push({
          artistId: artist.id,
          artistName: artist.name,
          success: false,
          error: err instanceof Error ? err.message : "Network error",
        });
      }

      setResults([...newResults]);

      if (i < sendable.length - 1) {
        await new Promise((r) => setTimeout(r, 1500));
      }
    }

    setStatus("done");
    onComplete();
  }

  const succeeded = results.filter((r) => r.success).length;
  const failed = results.filter((r) => !r.success).length;

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
      <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl w-full max-w-2xl max-h-[85vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-5 border-b border-[var(--border)]">
          <div>
            <h2 className="text-lg font-semibold">Bulk Email</h2>
            <p className="text-sm text-gray-400">
              {sendable.length} ready to send
              {flagged.length > 0 && (
                <span className="text-amber-400">
                  {" "}· {flagged.length} flagged
                </span>
              )}
              {noEmail.length > 0 && (
                <span className="text-red-400">
                  {" "}· {noEmail.length} no email
                </span>
              )}
            </p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-white" disabled={status === "sending"}>
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 flex-1 overflow-y-auto space-y-4">
          {status === "idle" && (
            <>
              {/* Flagged artists — completely blocked */}
              {flagged.length > 0 && (
                <div className="bg-amber-500/5 border border-amber-500/20 rounded-lg p-4">
                  <div className="flex items-start gap-2 mb-3">
                    <AlertTriangle className="w-4 h-4 text-amber-400 mt-0.5 shrink-0" />
                    <div>
                      <p className="text-sm text-amber-400 font-medium">
                        {flagged.length} flagged artist{flagged.length !== 1 ? "s" : ""} excluded
                      </p>
                      <p className="text-xs text-gray-500 mt-0.5">
                        Flagged artists cannot receive emails. Unflag them from the Artists table after reviewing.
                      </p>
                    </div>
                  </div>
                  <div className="bg-[var(--background)] border border-[var(--border)] rounded-lg max-h-32 overflow-y-auto">
                    {flagged.map((a) => (
                      <div key={a.id} className="flex items-center gap-2 px-3 py-2 text-xs border-b border-[var(--border)] last:border-0">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                        <span className="text-gray-300">{a.name}</span>
                        <span className="text-amber-400/60 ml-auto">{a.flag_reason || "Flagged"}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* No email warning */}
              {noEmail.length > 0 && (
                <div className="bg-red-500/5 border border-red-500/20 rounded-lg p-3">
                  <p className="text-xs text-red-400">
                    {noEmail.length} artist{noEmail.length !== 1 ? "s" : ""} skipped — no email found. Run Enrich All to discover contacts.
                  </p>
                </div>
              )}

              {/* Template picker */}
              {sendable.length > 0 && (
                <>
                  <div>
                    <label className="text-xs text-gray-400 mb-1 block">Template</label>
                    <select
                      value={selectedTemplate}
                      onChange={(e) => setSelectedTemplate(e.target.value)}
                      className="w-full bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white"
                    >
                      <option value="">— Select a template —</option>
                      {templates.map((t) => (
                        <option key={t.id} value={t.id}>{t.name}</option>
                      ))}
                    </select>
                  </div>

                  {/* Preview */}
                  {template && previewArtist && (
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <label className="text-xs text-gray-400">
                          Preview — {previewArtist.name} ({previewIndex + 1}/{sendable.length})
                        </label>
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => setPreviewIndex(Math.max(0, previewIndex - 1))}
                            disabled={previewIndex === 0}
                            className="p-1 text-gray-400 hover:text-white disabled:opacity-30"
                          >
                            <ChevronLeft className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => setPreviewIndex(Math.min(sendable.length - 1, previewIndex + 1))}
                            disabled={previewIndex === sendable.length - 1}
                            className="p-1 text-gray-400 hover:text-white disabled:opacity-30"
                          >
                            <ChevronRight className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      <div className="bg-[var(--background)] border border-[var(--border)] rounded-lg p-4 space-y-2">
                        <div className="text-xs text-gray-500">
                          To: <span className="text-gray-300">{previewArtist.manager_email || previewArtist.email}</span>
                          <Shield className="w-3 h-3 text-green-400 inline ml-1 -mt-0.5" />
                        </div>
                        <div className="text-xs text-gray-500">
                          Subject: <span className="text-gray-300">
                            {personalizeTemplate(template.subject, buildVars(previewArtist))}
                          </span>
                        </div>
                        <hr className="border-[var(--border)]" />
                        <div className="text-sm text-gray-300 whitespace-pre-wrap leading-relaxed max-h-48 overflow-y-auto">
                          {personalizeTemplate(template.body, buildVars(previewArtist))}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Verified recipient list */}
                  <div>
                    <label className="text-xs text-gray-400 mb-2 block flex items-center gap-1">
                      <Shield className="w-3 h-3 text-green-400" />
                      Verified recipients ({sendable.length})
                    </label>
                    <div className="bg-[var(--background)] border border-[var(--border)] rounded-lg max-h-32 overflow-y-auto">
                      {sendable.map((a) => (
                        <div key={a.id} className="flex items-center justify-between px-3 py-1.5 text-xs border-b border-[var(--border)] last:border-0">
                          <span className="text-gray-300 flex items-center gap-1">
                            <Shield className="w-3 h-3 text-green-400" />
                            {a.name}
                          </span>
                          <span className="text-gray-500">{a.manager_email || a.email}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {sendable.length === 0 && (
                <div className="text-center py-6">
                  <ShieldAlert className="w-8 h-8 text-yellow-500 mx-auto mb-2" />
                  <p className="text-sm text-gray-400">No verified contacts to send to.</p>
                  <p className="text-xs text-gray-500 mt-1">
                    Use "Find Contacts" on each artist or add emails manually above, then confirm.
                  </p>
                </div>
              )}
            </>
          )}

          {/* Sending progress */}
          {status === "sending" && (
            <div className="space-y-4">
              <div>
                <div className="flex items-center justify-between text-sm mb-2">
                  <span className="text-gray-400">Sending to {sendable[currentIndex]?.name}...</span>
                  <span className="text-gray-500">{results.length}/{sendable.length}</span>
                </div>
                <div className="w-full bg-[var(--background)] rounded-full h-2">
                  <div
                    className="bg-[var(--accent)] h-2 rounded-full transition-all duration-300"
                    style={{ width: `${(results.length / sendable.length) * 100}%` }}
                  />
                </div>
              </div>

              <div className="bg-[var(--background)] border border-[var(--border)] rounded-lg max-h-48 overflow-y-auto">
                {results.map((r) => (
                  <div key={r.artistId} className="flex items-center gap-2 px-3 py-2 text-xs border-b border-[var(--border)] last:border-0">
                    {r.success ? (
                      <CheckCircle className="w-3.5 h-3.5 text-green-400 shrink-0" />
                    ) : (
                      <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                    )}
                    <span className="text-gray-300">{r.artistName}</span>
                    {r.error && <span className="text-red-400 ml-auto">{r.error}</span>}
                  </div>
                ))}
                {results.length < sendable.length && (
                  <div className="flex items-center gap-2 px-3 py-2 text-xs">
                    <Loader2 className="w-3.5 h-3.5 text-gray-500 animate-spin" />
                    <span className="text-gray-500">{sendable[currentIndex]?.name}</span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Done */}
          {status === "done" && (
            <div className="space-y-4">
              <div className="text-center py-4">
                <CheckCircle className="w-10 h-10 text-green-400 mx-auto mb-3" />
                <p className="text-lg font-semibold">{succeeded} email{succeeded !== 1 ? "s" : ""} sent</p>
                {failed > 0 && <p className="text-sm text-red-400 mt-1">{failed} failed</p>}
              </div>

              <div className="bg-[var(--background)] border border-[var(--border)] rounded-lg max-h-48 overflow-y-auto">
                {results.map((r) => (
                  <div key={r.artistId} className="flex items-center gap-2 px-3 py-2 text-xs border-b border-[var(--border)] last:border-0">
                    {r.success ? (
                      <CheckCircle className="w-3.5 h-3.5 text-green-400 shrink-0" />
                    ) : (
                      <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                    )}
                    <span className="text-gray-300">{r.artistName}</span>
                    {r.error && <span className="text-red-400 ml-auto">{r.error}</span>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-5 border-t border-[var(--border)] flex items-center justify-between">
          {status === "idle" && sendable.length > 0 && (
            <>
              {!confirmed ? (
                <>
                  <p className="text-xs text-gray-500">
                    Review recipients above before confirming.
                  </p>
                  <button
                    onClick={() => setConfirmed(true)}
                    disabled={!selectedTemplate}
                    className="px-5 py-2 bg-yellow-500/10 border border-yellow-500/30 text-yellow-400 hover:bg-yellow-500/20 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg text-sm font-medium transition-colors flex items-center gap-2"
                  >
                    <Shield className="w-4 h-4" />
                    I've reviewed — confirm send
                  </button>
                </>
              ) : (
                <>
                  <button onClick={() => setConfirmed(false)} className="px-4 py-2 text-sm text-gray-400 hover:text-white">
                    Go back
                  </button>
                  <button
                    onClick={handleSendAll}
                    className="px-5 py-2 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white rounded-lg text-sm font-medium transition-colors flex items-center gap-2"
                  >
                    <Send className="w-4 h-4" />
                    Send {sendable.length} Email{sendable.length !== 1 ? "s" : ""}
                  </button>
                </>
              )}
            </>
          )}
          {status === "idle" && sendable.length === 0 && (
            <button onClick={onClose} className="ml-auto px-4 py-2 text-sm text-gray-400 hover:text-white">
              Close
            </button>
          )}
          {status === "sending" && (
            <p className="text-xs text-gray-500 ml-auto">Do not close this window while sending...</p>
          )}
          {status === "done" && (
            <button
              onClick={onClose}
              className="ml-auto px-5 py-2 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white rounded-lg text-sm font-medium transition-colors"
            >
              Done
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
