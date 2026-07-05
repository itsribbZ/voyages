"use client";

import { useState, useEffect } from "react";
import { Save, Mail, Music2, CheckCircle, AlertCircle } from "lucide-react";

interface Settings {
  spotify_client_id: string;
  spotify_client_secret: string;
  sender_name: string;
  sender_email: string;
  sender_phone: string;
  company_name: string;
  form_link: string;
}

export default function SettingsPage() {
  const [settings, setSettings] = useState<Settings>({
    spotify_client_id: "",
    spotify_client_secret: "",
    sender_name: "Jacob Ribbe",
    sender_email: "you@example.com",
    sender_phone: "+1 000-000-0000",
    company_name: "Voyager Publishing",
    form_link: "https://example.com/your-form",
  });
  const [saved, setSaved] = useState(false);
  const [gmailStatus, setGmailStatus] = useState<{ configured: boolean; email: string | null } | null>(null);

  useEffect(() => {
    fetch("/api/email/status").then((r) => r.json()).then(setGmailStatus).catch(() => {});
    const stored = localStorage.getItem("voyager_settings");
    if (stored) {
      setSettings({ ...settings, ...JSON.parse(stored) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleSave() {
    localStorage.setItem("voyager_settings", JSON.stringify(settings));
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }

  function update(key: keyof Settings, value: string) {
    setSettings((prev) => ({ ...prev, [key]: value }));
  }

  return (
    <div className="max-w-2xl">
      <div className="mb-6">
        <h1 className="text-2xl font-bold">Settings</h1>
        <p className="text-gray-400 text-sm mt-1">Configure API keys and sender details</p>
      </div>

      <div className="space-y-6">
        {/* Spotify API */}
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-5">
          <h2 className="text-sm font-semibold flex items-center gap-2 mb-4">
            <Music2 className="w-4 h-4 text-green-400" />
            Spotify API
          </h2>
          <p className="text-xs text-gray-500 mb-4">
            Get credentials at developer.spotify.com — create an app, copy Client ID &amp; Secret.
            These go in your .env.local file.
          </p>
          <div className="space-y-3">
            <div>
              <label className="text-xs text-gray-400 mb-1 block">Client ID</label>
              <input
                type="text"
                value={settings.spotify_client_id}
                onChange={(e) => update("spotify_client_id", e.target.value)}
                placeholder="Your Spotify Client ID"
                className="w-full bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white font-mono"
              />
            </div>
            <div>
              <label className="text-xs text-gray-400 mb-1 block">Client Secret</label>
              <input
                type="password"
                value={settings.spotify_client_secret}
                onChange={(e) => update("spotify_client_secret", e.target.value)}
                placeholder="Your Spotify Client Secret"
                className="w-full bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white font-mono"
              />
            </div>
          </div>
        </div>

        {/* Gmail SMTP */}
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-5">
          <h2 className="text-sm font-semibold flex items-center gap-2 mb-4">
            <Mail className="w-4 h-4 text-blue-400" />
            Gmail SMTP
          </h2>
          {gmailStatus?.configured ? (
            <>
              <div className="flex items-center gap-2 text-sm">
                <CheckCircle className="w-4 h-4 text-green-400" />
                <span className="text-green-400">Connected</span>
                <span className="text-gray-500">— {gmailStatus.email}</span>
              </div>
              <p className="text-xs text-gray-500 mt-3">
                Emails send as &quot;{settings.sender_name}&quot; via Gmail app password.
              </p>
            </>
          ) : (
            <>
              <div className="flex items-center gap-2 text-sm">
                <AlertCircle className="w-4 h-4 text-red-400" />
                <span className="text-red-400">Not configured</span>
              </div>
              <p className="text-xs text-gray-500 mt-3">
                Add GMAIL_ADDRESS and GMAIL_APP_PASSWORD to .env.local to enable email sending.
              </p>
            </>
          )}
        </div>

        {/* Sender Details */}
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-5">
          <h2 className="text-sm font-semibold flex items-center gap-2 mb-4">
            <Mail className="w-4 h-4 text-[var(--accent)]" />
            Sender Details
          </h2>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-gray-400 mb-1 block">Your Name</label>
              <input
                type="text"
                value={settings.sender_name}
                onChange={(e) => update("sender_name", e.target.value)}
                className="w-full bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="text-xs text-gray-400 mb-1 block">Company</label>
              <input
                type="text"
                value={settings.company_name}
                onChange={(e) => update("company_name", e.target.value)}
                className="w-full bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="text-xs text-gray-400 mb-1 block">Email</label>
              <input
                type="email"
                value={settings.sender_email}
                onChange={(e) => update("sender_email", e.target.value)}
                className="w-full bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="text-xs text-gray-400 mb-1 block">Phone</label>
              <input
                type="tel"
                value={settings.sender_phone}
                onChange={(e) => update("sender_phone", e.target.value)}
                className="w-full bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white"
              />
            </div>
            <div className="col-span-2">
              <label className="text-xs text-gray-400 mb-1 block">Google Form Link</label>
              <input
                type="url"
                value={settings.form_link}
                onChange={(e) => update("form_link", e.target.value)}
                className="w-full bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-white font-mono"
              />
            </div>
          </div>
        </div>

        <button
          onClick={handleSave}
          className="flex items-center gap-2 px-5 py-2.5 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white rounded-lg text-sm font-medium transition-colors"
        >
          {saved ? (
            <>
              <CheckCircle className="w-4 h-4" />
              Saved!
            </>
          ) : (
            <>
              <Save className="w-4 h-4" />
              Save Settings
            </>
          )}
        </button>
      </div>
    </div>
  );
}
