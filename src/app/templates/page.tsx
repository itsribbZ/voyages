"use client";

import { useEffect, useState } from "react";
import { Plus, Trash2, Save, FileText } from "lucide-react";
import { supabase } from "@/lib/supabase";
import type { EmailTemplate } from "@/types";

// Generic sample templates — replace the placeholder copy with your own outreach voice
const DEFAULT_TEMPLATES: Omit<EmailTemplate, "id" | "created_at">[] = [
  {
    name: "Initial Outreach",
    subject: "Sync licensing intro — {artist_name}",
    body: `Hi {artist_name} team,

[Sample template — replace this body with your own outreach copy.]

My name is {sender_name} and I work in A&R at [Your Company]. I came across {artist_name}'s music and think it could be a fit for sync licensing and publishing opportunities.

[One or two sentences on what you offer and what the artist keeps.]

If you're interested, here's a link with more details: {form_link}

Best,
{sender_name}
[Your Title] | [Your Company]
{sender_email} | {sender_phone}`,
    is_default: true,
  },
  {
    name: "Follow-Up",
    subject: "Re: Sync licensing intro — {artist_name}",
    body: `Hi {artist_name} team,

[Sample template — replace this body with your own outreach copy.]

Just following up on my previous note about sync licensing opportunities for {artist_name} — no pressure at all, I just didn't want it to slip through the cracks.

If you're interested, here's that link again: {form_link}

Best,
{sender_name}
[Your Title] | [Your Company]
{sender_email} | {sender_phone}`,
    is_default: false,
  },
  {
    name: "High-Priority",
    subject: "{artist_name} — sync licensing opportunity",
    body: `Hi {artist_name} team,

[Sample template — replace this body with your own outreach copy.]

I'm {sender_name} with [Your Company]. {artist_name}'s {genre} sound could be a strong fit for the kinds of projects we pitch to.

[One or two sentences on terms — e.g. the artist keeps masters, rights, and creative control.]

If that sounds worth a conversation, I'd love to connect: {form_link}

Best,
{sender_name}
[Your Title] | [Your Company]
{sender_email} | {sender_phone}`,
    is_default: false,
  },
];

export default function TemplatesPage() {
  const [templates, setTemplates] = useState<EmailTemplate[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(true);

  // Edit form state
  const [editName, setEditName] = useState("");
  const [editSubject, setEditSubject] = useState("");
  const [editBody, setEditBody] = useState("");

  useEffect(() => {
    loadTemplates();
  }, []);

  async function loadTemplates() {
    const { data } = await supabase.from("templates").select("*").order("created_at");
    setTemplates(data || []);
    setLoading(false);
  }

  async function seedDefaults() {
    const { error } = await supabase.from("templates").insert(DEFAULT_TEMPLATES);
    if (!error) loadTemplates();
  }

  async function handleSave(id?: string) {
    if (!editName.trim() || !editSubject.trim() || !editBody.trim()) return;

    if (id) {
      await supabase.from("templates").update({
        name: editName,
        subject: editSubject,
        body: editBody,
      }).eq("id", id);
    } else {
      await supabase.from("templates").insert({
        name: editName,
        subject: editSubject,
        body: editBody,
        is_default: false,
      });
    }
    setEditing(null);
    setCreating(false);
    loadTemplates();
  }

  async function handleDelete(id: string) {
    if (!confirm("Delete this template? This cannot be undone.")) return;
    await supabase.from("templates").delete().eq("id", id);
    loadTemplates();
  }

  function startEdit(tmpl: EmailTemplate) {
    setEditing(tmpl.id);
    setEditName(tmpl.name);
    setEditSubject(tmpl.subject);
    setEditBody(tmpl.body);
  }

  function startCreate() {
    setCreating(true);
    setEditName("");
    setEditSubject("");
    setEditBody("");
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-[60vh]">
        <div className="text-gray-500">Loading templates...</div>
      </div>
    );
  }

  return (
    <div className="max-w-4xl">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold">Email Templates</h1>
          <p className="text-gray-400 text-sm mt-1">
            Personalize with variables: {"{artist_name}"}, {"{top_song}"}, {"{genre}"}, {"{listeners}"}, {"{form_link}"}
          </p>
        </div>
        <div className="flex gap-2">
          {templates.length === 0 && (
            <button
              onClick={seedDefaults}
              className="flex items-center gap-2 px-4 py-2 border border-[var(--border)] rounded-lg text-sm text-gray-300 hover:text-white hover:bg-white/5 transition-colors"
            >
              <FileText className="w-4 h-4" />
              Load Starter Templates
            </button>
          )}
          <button
            onClick={startCreate}
            className="flex items-center gap-2 px-4 py-2 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white rounded-lg text-sm font-medium transition-colors"
          >
            <Plus className="w-4 h-4" />
            New Template
          </button>
        </div>
      </div>

      {/* Editor */}
      {(editing || creating) && (
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-5 mb-6">
          <h3 className="text-sm font-semibold mb-4">
            {creating ? "New Template" : "Edit Template"}
          </h3>
          <div className="space-y-3">
            <input
              type="text"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              placeholder="Template name (e.g., 'Initial Outreach')"
              className="w-full bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white"
            />
            <input
              type="text"
              value={editSubject}
              onChange={(e) => setEditSubject(e.target.value)}
              placeholder="Email subject line"
              className="w-full bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white"
            />
            <textarea
              value={editBody}
              onChange={(e) => setEditBody(e.target.value)}
              rows={12}
              placeholder="Email body..."
              className="w-full bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white resize-y font-mono"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => { setEditing(null); setCreating(false); }}
                className="px-4 py-2 text-sm text-gray-400 hover:text-white"
              >
                Cancel
              </button>
              <button
                onClick={() => handleSave(editing || undefined)}
                className="flex items-center gap-2 px-4 py-2 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white rounded-lg text-sm font-medium transition-colors"
              >
                <Save className="w-4 h-4" />
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Template list */}
      <div className="space-y-3">
        {templates.length === 0 && !creating ? (
          <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-12 text-center">
            <FileText className="w-10 h-10 text-gray-500 mx-auto mb-3" />
            <p className="text-gray-400 mb-2">No templates yet</p>
            <p className="text-sm text-gray-500 mb-5">
              Load 3 sample outreach templates for sync/pub A&R, or create your own.
            </p>
            <button
              onClick={seedDefaults}
              className="px-6 py-3 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white rounded-lg text-sm font-medium transition-colors"
            >
              Load Starter Templates
            </button>
          </div>
        ) : (
          templates.map((tmpl) => (
            <div
              key={tmpl.id}
              className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-5"
            >
              <div className="flex items-start justify-between mb-3">
                <div>
                  <h3 className="font-semibold text-sm">{tmpl.name}</h3>
                  <p className="text-xs text-gray-500 mt-0.5">
                    Subject: <span className="text-gray-400">{tmpl.subject}</span>
                  </p>
                </div>
                <div className="flex gap-1">
                  <button
                    onClick={() => startEdit(tmpl)}
                    className="px-3 py-1 text-xs text-gray-400 hover:text-white border border-[var(--border)] rounded-lg transition-colors"
                  >
                    Edit
                  </button>
                  <button
                    onClick={() => handleDelete(tmpl.id)}
                    className="p-1 text-gray-500 hover:text-red-400 transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <pre className="text-xs text-gray-500 whitespace-pre-wrap bg-[var(--background)] rounded-lg p-3 max-h-32 overflow-y-auto">
                {tmpl.body}
              </pre>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
