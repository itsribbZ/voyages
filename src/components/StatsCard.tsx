"use client";

import { type LucideIcon } from "lucide-react";

interface StatsCardProps {
  label: string;
  value: string | number;
  icon: LucideIcon;
  change?: string;
  color?: string;
}

export default function StatsCard({ label, value, icon: Icon, change, color = "text-[var(--accent)]" }: StatsCardProps) {
  return (
    <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-5">
      <div className="flex items-center justify-between mb-3">
        <span className="text-sm text-gray-400">{label}</span>
        <Icon className={`w-5 h-5 ${color}`} />
      </div>
      <p className="text-2xl font-bold">{value}</p>
      {change && <p className="text-xs text-green-400 mt-1">{change}</p>}
    </div>
  );
}
