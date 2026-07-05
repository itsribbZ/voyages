"use client";

import { useEffect, useState } from "react";
import { Users, Send, MessageSquare, TrendingUp, CheckCircle, Clock } from "lucide-react";
import { supabase } from "@/lib/supabase";
import StatsCard from "@/components/StatsCard";
import ScoreBadge from "@/components/ScoreBadge";
import type { Artist, ActivityLog, ArtistStatus } from "@/types";

export default function Dashboard() {
  const [artists, setArtists] = useState<Artist[]>([]);
  const [activity, setActivity] = useState<(ActivityLog & { artist?: Artist })[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Check for email replies in background, then load dashboard data
    fetch("/api/email/check-replies", { method: "POST" })
      .catch(() => {})
      .finally(() => loadData());
  }, []);

  async function loadData() {
    const [artistRes, activityRes] = await Promise.all([
      supabase.from("artists").select("*").order("score", { ascending: false }),
      supabase
        .from("activity_log")
        .select("*, artist:artists(*)")
        .order("created_at", { ascending: false })
        .limit(10),
    ]);
    setArtists(artistRes.data || []);
    setActivity(activityRes.data || []);
    setLoading(false);
  }

  const statusCounts = artists.reduce(
    (acc, a) => ({ ...acc, [a.status]: (acc[a.status as ArtistStatus] || 0) + 1 }),
    {} as Record<string, number>
  );

  const contacted = (statusCounts["contacted"] || 0) + (statusCounts["responded"] || 0) + (statusCounts["negotiating"] || 0) + (statusCounts["signed"] || 0);
  const responded = (statusCounts["responded"] || 0) + (statusCounts["negotiating"] || 0) + (statusCounts["signed"] || 0);
  const responseRate = contacted > 0 ? Math.round((responded / contacted) * 100) : 0;
  const topArtists = artists.slice(0, 5);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-[60vh]">
        <div className="text-gray-500">Loading dashboard...</div>
      </div>
    );
  }

  return (
    <div className="max-w-6xl">
      <div className="mb-8">
        <h1 className="text-2xl font-bold">Dashboard</h1>
        <p className="text-gray-400 text-sm mt-1">Voyager Publishing A&R pipeline overview</p>
      </div>

      <div className="grid grid-cols-4 gap-4 mb-8">
        <StatsCard label="Total Artists" value={artists.length} icon={Users} />
        <StatsCard label="Contacted" value={contacted} icon={Send} color="text-yellow-400" />
        <StatsCard label="Responded" value={responded} icon={MessageSquare} color="text-orange-400" />
        <StatsCard label="Response Rate" value={`${responseRate}%`} icon={TrendingUp} color="text-green-400" />
      </div>

      <div className="grid grid-cols-2 gap-6">
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-5">
          <h2 className="text-sm font-semibold text-gray-400 uppercase tracking-wider mb-4 flex items-center gap-2">
            <CheckCircle className="w-4 h-4 text-[var(--accent)]" />
            Top Leads
          </h2>
          {topArtists.length === 0 ? (
            <p className="text-sm text-gray-500 py-4">No artists yet. Import your first batch!</p>
          ) : (
            <div className="space-y-3">
              {topArtists.map((artist) => (
                <div
                  key={artist.id}
                  className="flex items-center justify-between py-2 px-3 rounded-lg hover:bg-white/[0.02]"
                >
                  <div className="flex items-center gap-3">
                    {artist.image_url ? (
                      <img src={artist.image_url} alt="" className="w-8 h-8 rounded-full object-cover" />
                    ) : (
                      <div className="w-8 h-8 rounded-full bg-[var(--border)] flex items-center justify-center text-xs font-medium">
                        {artist.name.charAt(0)}
                      </div>
                    )}
                    <div>
                      <p className="text-sm font-medium">{artist.name}</p>
                      <p className="text-xs text-gray-500">
                        {artist.monthly_listeners?.toLocaleString() || "?"} listeners
                      </p>
                    </div>
                  </div>
                  <ScoreBadge score={artist.score} />
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-5">
          <h2 className="text-sm font-semibold text-gray-400 uppercase tracking-wider mb-4 flex items-center gap-2">
            <Clock className="w-4 h-4 text-[var(--accent)]" />
            Recent Activity
          </h2>
          {activity.length === 0 ? (
            <p className="text-sm text-gray-500 py-4">No activity yet.</p>
          ) : (
            <div className="space-y-2">
              {activity.map((log) => (
                <div key={log.id} className="flex items-start gap-3 py-2 px-3 rounded-lg">
                  <div className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] mt-2 shrink-0" />
                  <div>
                    <p className="text-sm">
                      <span className="font-medium">{log.artist?.name || "Unknown"}</span>
                      {" — "}
                      {log.action}
                    </p>
                    {log.details && <p className="text-xs text-gray-500">{log.details}</p>}
                    <p className="text-xs text-gray-600 mt-0.5">
                      {new Date(log.created_at).toLocaleDateString()}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="mt-6 bg-[var(--card)] border border-[var(--border)] rounded-xl p-5">
        <h2 className="text-sm font-semibold text-gray-400 uppercase tracking-wider mb-4">
          Pipeline
        </h2>
        <div className="flex gap-3">
          {[
            { label: "New", key: "new", color: "bg-gray-500" },
            { label: "Researching", key: "researching", color: "bg-blue-500" },
            { label: "Qualified", key: "qualified", color: "bg-cyan-500" },
            { label: "Contacted", key: "contacted", color: "bg-yellow-500" },
            { label: "Responded", key: "responded", color: "bg-orange-500" },
            { label: "Negotiating", key: "negotiating", color: "bg-purple-500" },
            { label: "Signed", key: "signed", color: "bg-green-500" },
          ].map(({ label, key, color }) => (
            <div key={key} className="flex-1 text-center">
              <div className={`h-2 rounded-full ${color} mb-2`} style={{
                opacity: (statusCounts[key] || 0) > 0 ? 1 : 0.2,
              }} />
              <p className="text-lg font-bold">{statusCounts[key] || 0}</p>
              <p className="text-xs text-gray-500">{label}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
