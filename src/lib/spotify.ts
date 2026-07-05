interface SpotifyToken {
  access_token: string;
  expires_at: number;
}

let tokenCache: SpotifyToken | null = null;

async function getAccessToken(): Promise<string> {
  if (tokenCache && tokenCache.expires_at > Date.now()) {
    return tokenCache.access_token;
  }

  const clientId = process.env.SPOTIFY_CLIENT_ID!;
  const clientSecret = process.env.SPOTIFY_CLIENT_SECRET!;

  const response = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
    },
    body: "grant_type=client_credentials",
  });

  const data = await response.json();
  tokenCache = {
    access_token: data.access_token,
    expires_at: Date.now() + (data.expires_in - 60) * 1000,
  };

  return data.access_token;
}

export async function searchArtist(name: string) {
  const token = await getAccessToken();
  const response = await fetch(
    `https://api.spotify.com/v1/search?q=${encodeURIComponent(name)}&type=artist&limit=5`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  const data = await response.json();
  return data.artists?.items || [];
}

export async function getArtist(spotifyId: string) {
  const token = await getAccessToken();
  const response = await fetch(
    `https://api.spotify.com/v1/artists/${spotifyId}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  return response.json();
}

export async function getArtistTopTracks(spotifyId: string) {
  const token = await getAccessToken();
  const response = await fetch(
    `https://api.spotify.com/v1/artists/${spotifyId}/top-tracks?market=US`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!response.ok) {
    throw new Error(`Spotify top-tracks returned ${response.status}`);
  }
  const data = await response.json();
  return data.tracks || [];
}

/**
 * Album copyright (P/C)-lines for an artist + latest release date. The (P)-line names the
 * distributor/label (e.g. "(P) 2025 DistroKid" = indie; "...Sony Music" = signed) — used by the
 * publishing check. copyrights[] survives the Feb-2026 dev-mode cuts (only batch endpoints died);
 * album.label was removed, so we read copyrights text, not label.
 */
export async function getArtistCopyrights(
  spotifyId: string,
): Promise<{ copyrights: string[]; latestRelease: string | null }> {
  const token = await getAccessToken();
  const albumsRes = await fetch(
    `https://api.spotify.com/v1/artists/${spotifyId}/albums?include_groups=album,single&market=US&limit=10`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!albumsRes.ok) return { copyrights: [], latestRelease: null };
  const albumsData = await albumsRes.json();
  const items: Array<{ id: string; release_date?: string }> = albumsData.items || [];
  if (items.length === 0) return { copyrights: [], latestRelease: null };

  const sorted = [...items].sort((a, b) => (b.release_date || "").localeCompare(a.release_date || ""));
  const latestRelease = sorted[0]?.release_date || null;

  const copyrights: string[] = [];
  for (const album of sorted.slice(0, 2)) {
    const aRes = await fetch(`https://api.spotify.com/v1/albums/${album.id}?market=US`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (aRes.ok) {
      const aData = await aRes.json();
      for (const c of (aData.copyrights || []) as Array<{ text?: string }>) {
        if (c?.text) copyrights.push(c.text);
      }
    }
  }
  return { copyrights: [...new Set(copyrights)], latestRelease };
}
