// Reads a score from an app.rustel.cc share link: #z=, #code= or #<base64>.
// #r= links need app.rustel.cc's word list, so they stay there.

const MAX_SCORE_BYTES = 1 << 20;

function fromBase64Url(text) {
  const base64 = text.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const out = await new Response(stream).arrayBuffer();
  if (out.byteLength > MAX_SCORE_BYTES) throw new Error("score too large");
  return new Uint8Array(out);
}

// The score's text, or null when the hash holds no score this page reads.
export async function scoreFromHash(hash) {
  const body = hash.slice(1);
  if (!body || body.startsWith("r=")) return null;
  try {
    if (body.startsWith("code=")) return decodeURIComponent(body.slice(5));
    const bytes = body.startsWith("z=")
      ? await inflate(fromBase64Url(body.slice(2)))
      : fromBase64Url(decodeURIComponent(body));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

// A file name stem from the score's @title, or "link".
export function scoreName(text) {
  const title = /@title\s+([^\n*]+)/.exec(text)?.[1] ?? "";
  const slug = title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug || "link";
}

async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function toBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

// The #z= hash for a score, as app.rustel.cc reads it.
export async function hashFromScore(text) {
  return `#z=${toBase64Url(await deflate(new TextEncoder().encode(text)))}`;
}
