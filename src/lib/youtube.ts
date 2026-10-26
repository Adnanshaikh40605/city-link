/** Accept a raw 11-char id or a YouTube watch/share/embed URL. */
export function extractYoutubeId(input: string | null | undefined): string | null {
  if (input == null) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^[\w-]{11}$/.test(trimmed)) return trimmed;
  try {
    const url = new URL(trimmed);
    const host = url.hostname.replace(/^www\./, '');
    if (host === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0] ?? '';
      return /^[\w-]{11}$/.test(id) ? id : trimmed;
    }
    if (host.endsWith('youtube.com')) {
      const v = url.searchParams.get('v');
      if (v && /^[\w-]{11}$/.test(v)) return v;
      const parts = url.pathname.split('/').filter(Boolean);
      for (const key of ['embed', 'live', 'shorts']) {
        const i = parts.indexOf(key);
        const id = i >= 0 ? parts[i + 1] : '';
        if (id && /^[\w-]{11}$/.test(id)) return id;
      }
    }
  } catch {
    return trimmed;
  }
  return trimmed;
}

/** Public view count from the YouTube Data API. Returns null when no key is set. */
export async function fetchYoutubeViewCount(videoId: string): Promise<number | null> {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) return null;
  try {
    const url = new URL('https://www.googleapis.com/youtube/v3/videos');
    url.searchParams.set('part', 'statistics');
    url.searchParams.set('id', videoId);
    url.searchParams.set('key', key);
    const res = await fetch(url);
    if (!res.ok) return null;
    const body = (await res.json()) as {
      items?: { statistics?: { viewCount?: string } }[];
    };
    const raw = body.items?.[0]?.statistics?.viewCount;
    if (!raw) return null;
    const count = Number(raw);
    return Number.isFinite(count) ? count : null;
  } catch {
    return null;
  }
}
