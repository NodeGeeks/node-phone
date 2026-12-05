const PREFERRED = ["OPUS", "PCMU", "PCMA", "G722", "TELEPHONE-EVENT"];

/**
 * Reorder payload types on every audio m-line so Opus, PCMU, PCMA, G.722,
 * and telephone-event (RFC 4733) are offered first. Other codecs stay available.
 */
export function orderAudioCodecs(sdp: string): string {
  const lines = sdp.split(/\r\n/);
  const names = new Map<string, string>();
  for (const line of lines) {
    const match = /^a=rtpmap:(\d+)\s+([^/\s]+)/i.exec(line);
    if (match?.[1] && match[2]) names.set(match[1], match[2].toUpperCase());
  }

  return lines
    .map((line) => {
      if (!line.startsWith("m=audio ")) return line;
      const parts = line.split(" ");
      if (parts.length < 4) return line;
      const payloads = parts.slice(3);
      const ranked = payloads
        .map((payload, index) => ({ payload, index, rank: codecRank(names.get(payload)) }))
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .map((item) => item.payload);
      return [...parts.slice(0, 3), ...ranked].join(" ");
    })
    .join("\r\n");
}

function codecRank(name: string | undefined): number {
  if (!name) return PREFERRED.length + 1;
  const normalized = name.replace(".", "");
  const index = PREFERRED.findIndex((codec) => normalized === codec);
  return index === -1 ? PREFERRED.length : index;
}
