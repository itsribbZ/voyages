"use client";

import { useState, useRef } from "react";
import { Upload, X, FileSpreadsheet, AlertTriangle } from "lucide-react";
import Papa from "papaparse";

interface ImportModalProps {
  open: boolean;
  onClose: () => void;
  onImport: (artists: ImportedArtist[]) => void;
}

export interface ImportedArtist {
  name: string;
  email?: string;
  manager_name?: string;
  manager_email?: string;
  spotify_url?: string;
  monthly_listeners?: number;
  genres?: string;
  notes?: string;
  flagged?: boolean;
  flag_reason?: string;
}

export default function ImportModal({ open, onClose, onImport }: ImportModalProps) {
  const [data, setData] = useState<ImportedArtist[]>([]);
  const [fileName, setFileName] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  if (!open) return null;

  function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);

    Papa.parse<Record<string, string>>(file, {
      header: true,
      skipEmptyLines: true,
      complete(results) {
        const mapped: ImportedArtist[] = results.data.map((row) => {
          const notes = row.notes || row.Notes || "";
          const flagMatch = notes.match(/FLAG:\s*(.+?)(?:\s*\||$)/);
          return {
            name: row.name || row.Name || row.artist || row.Artist || "",
            email: row.email || row.Email || "",
            manager_name: row.manager_name || row.Manager || row.manager || "",
            manager_email: row.manager_email || row["Manager Email"] || "",
            spotify_url: row.spotify_url || row.Spotify || row.spotify || "",
            monthly_listeners: parseInt(row.monthly_listeners || row.listeners || "0") || undefined,
            genres: row.genres || row.genre || row.Genre || "",
            notes,
            flagged: !!flagMatch,
            flag_reason: flagMatch ? flagMatch[1].trim() : undefined,
          };
        });
        setData(mapped.filter((a) => a.name));
      },
    });
  }

  function handleImport() {
    onImport(data);
    setData([]);
    setFileName("");
    onClose();
  }

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
      <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl w-full max-w-2xl max-h-[80vh] flex flex-col">
        <div className="flex items-center justify-between p-5 border-b border-[var(--border)]">
          <h2 className="text-lg font-semibold">Import Artists</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-white">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 flex-1 overflow-y-auto">
          {data.length === 0 ? (
            <div>
              <div
                className="border-2 border-dashed border-[var(--border)] rounded-xl p-10 text-center cursor-pointer hover:border-[var(--accent)]/50 transition-colors"
                onClick={() => fileRef.current?.click()}
              >
                <Upload className="w-10 h-10 text-gray-500 mx-auto mb-3" />
                <p className="text-sm text-gray-400 mb-1">
                  Drop a CSV file or click to browse
                </p>
                <p className="text-xs text-gray-500">
                  Columns: name, email, manager_name, manager_email, spotify_url, monthly_listeners, genres, notes
                </p>
              </div>
              <input
                ref={fileRef}
                type="file"
                accept=".csv,.tsv,.txt"
                className="hidden"
                onChange={handleFile}
              />

              <div className="mt-4 p-4 bg-[var(--background)] rounded-lg">
                <p className="text-xs text-gray-400 font-medium mb-2 flex items-center gap-2">
                  <FileSpreadsheet className="w-3.5 h-3.5" /> CSV Format Example
                </p>
                <code className="text-xs text-gray-500 block">
                  name,email,spotify_url,monthly_listeners<br />
                  Beach Vacation,beachvacation@gmail.com,https://open.spotify.com/artist/...,45000<br />
                  Lunar Moth,info@lunarmoth.com,,120000
                </code>
              </div>
            </div>
          ) : (
            <div>
              <p className="text-sm text-gray-400 mb-3">
                {fileName} — <span className="text-white font-medium">{data.length} artists</span> found
                {data.some((a) => a.flagged) && (
                  <span className="ml-2 text-amber-400">
                    ({data.filter((a) => a.flagged).length} flagged — email blocked until reviewed)
                  </span>
                )}
              </p>
              <div className="rounded-lg border border-[var(--border)] overflow-hidden">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-[var(--background)]">
                      <th className="text-left px-3 py-2 text-gray-400 font-medium">Name</th>
                      <th className="text-left px-3 py-2 text-gray-400 font-medium">Email</th>
                      <th className="text-left px-3 py-2 text-gray-400 font-medium">Listeners</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.slice(0, 20).map((a, i) => (
                      <tr key={i} className={`border-t border-[var(--border)] ${a.flagged ? "bg-amber-500/5" : ""}`}>
                        <td className="px-3 py-2">
                          <span className="flex items-center gap-1.5">
                            {a.flagged && <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />}
                            {a.name}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-gray-400">{a.email || "—"}</td>
                        <td className="px-3 py-2 text-gray-400">
                          {a.monthly_listeners?.toLocaleString() || "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {data.length > 20 && (
                  <p className="text-xs text-gray-500 px-3 py-2 bg-[var(--background)]">
                    + {data.length - 20} more...
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        {data.length > 0 && (
          <div className="p-5 border-t border-[var(--border)] flex justify-end gap-3">
            <button
              onClick={() => { setData([]); setFileName(""); }}
              className="px-4 py-2 text-sm text-gray-400 hover:text-white"
            >
              Clear
            </button>
            <button
              onClick={handleImport}
              className="px-5 py-2 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white rounded-lg text-sm font-medium transition-colors"
            >
              Import {data.length} Artists
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
