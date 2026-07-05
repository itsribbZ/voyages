/**
 * LLM contact extraction (local Ollama) — Phase 4.8 of the finder.
 *
 * Takes the scraped bio/contact text + the regex-found emails and uses a local model to
 * (a) classify each email's role better than substring matching, and (b) NAME the
 * decision-maker (manager/booking) when the text states it. Self-owned + free (Jacob's
 * Ollama, RTX PRO 4000). Defaults to a FAST model (llama3.2:3b ≈ 4.5s); set OLLAMA_MODEL to
 * a bigger one (e.g. qwen3.6:35b) for a deeper pass (slower).
 *
 * HALLUCINATION GUARD: emails are NOT invented — the model may only label emails from the
 * allowed list; anything else is dropped. Degrades gracefully (returns null) if Ollama is down.
 */
const OLLAMA_BASE = process.env.OLLAMA_URL || "http://localhost:11434";
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || "llama3.2:3b";
const OLLAMA_TIMEOUT_MS = Number(process.env.OLLAMA_TIMEOUT_MS) || 30000;

export type ContactRole = "management" | "booking" | "press" | "general";
export interface LlmContact {
  email: string;
  role: ContactRole;
  name: string | null;
  company: string | null;
}

const SCHEMA = {
  type: "object",
  properties: {
    contacts: {
      type: "array",
      items: {
        type: "object",
        properties: {
          email: { type: "string" },
          role: { type: "string", enum: ["management", "booking", "press", "general"] },
          name: { type: "string" },
          company: { type: "string" },
        },
        required: ["email", "role"],
      },
    },
  },
  required: ["contacts"],
};

export function buildExtractionPrompt(text: string, emails: string[]): string {
  return [
    "You label contacts for a music A&R scout. From the SOURCE text, for EACH email in the ALLOWED list,",
    "output its role (management, booking, press, or general) and the person's name + company if the text",
    "states them (otherwise leave them out). Do NOT invent emails — only use emails from the ALLOWED list.",
    `ALLOWED EMAILS: ${emails.join(", ")}`,
    "",
    "SOURCE:",
    text.slice(0, 4000),
  ].join("\n");
}

const VALID_ROLES: ContactRole[] = ["management", "booking", "press", "general"];
const NULLISH = /^(not stated|not provided|n\/?a|none|null|unknown|undefined)$/i;

/** Validate model output + hallucination-guard against the allowed email set. */
export function sanitizeLlmContacts(raw: unknown, allowedEmails: string[]): LlmContact[] {
  const allow = new Set(allowedEmails.map((e) => e.toLowerCase().trim()));
  const arr = (raw as { contacts?: unknown })?.contacts;
  if (!Array.isArray(arr)) return [];
  const clean = (v: unknown): string | null => {
    const s = typeof v === "string" ? v.trim() : "";
    return s && !NULLISH.test(s) ? s : null;
  };
  const out: LlmContact[] = [];
  const seen = new Set<string>();
  for (const c of arr) {
    const email = typeof (c as { email?: unknown })?.email === "string" ? (c as { email: string }).email.toLowerCase().trim() : "";
    if (!allow.has(email) || seen.has(email)) continue; // guard: only real, allowed emails
    seen.add(email);
    const roleRaw = (c as { role?: unknown })?.role;
    const role = (typeof roleRaw === "string" && VALID_ROLES.includes(roleRaw.toLowerCase() as ContactRole))
      ? (roleRaw.toLowerCase() as ContactRole)
      : "general";
    out.push({ email, role, name: clean((c as { name?: unknown })?.name), company: clean((c as { company?: unknown })?.company) });
  }
  return out;
}

/** Classify + name contacts from text via local Ollama. Returns null on any failure (caller falls back to regex). */
export async function llmClassifyContacts(text: string, emails: string[]): Promise<LlmContact[] | null> {
  if (!text || !text.trim() || emails.length === 0) return null;
  try {
    const res = await fetch(`${OLLAMA_BASE}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: OLLAMA_MODEL,
        format: SCHEMA,
        stream: false,
        options: { temperature: 0 },
        messages: [{ role: "user", content: buildExtractionPrompt(text, emails) }],
      }),
      signal: AbortSignal.timeout(OLLAMA_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { message?: { content?: string } };
    const parsed = JSON.parse(j?.message?.content || "{}");
    return sanitizeLlmContacts(parsed, emails);
  } catch {
    return null; // Ollama down / timeout / bad JSON → graceful fallback to regex roles
  }
}
