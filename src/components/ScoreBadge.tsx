"use client";

import { getScoreLabel } from "@/lib/scoring";

export default function ScoreBadge({ score }: { score: number }) {
  const { label, color, bg } = getScoreLabel(score);
  return (
    <div className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium ${color} ${bg}`}>
      <span className="font-bold">{score}</span>
      <span className="opacity-70">/ {label}</span>
    </div>
  );
}
