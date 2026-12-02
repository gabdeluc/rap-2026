import { groupKey } from "../../scripts/lib/normalize.js";

export const MANUAL_STORAGE_KEY = "rap2026:manual-albums:v1";
const ALLOWED_KINDS = new Set(["album", "ep", "mixtape"]);
const MAX_MANUAL_ALBUMS = 500;

function makeId() {
  const uuid = globalThis.crypto?.randomUUID?.();
  return `manual-${uuid ?? `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`}`;
}

function isValidDate(value) {
  const match = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = match[2] ? Number(match[2]) : null;
  const day = match[3] ? Number(match[3]) : null;
  if (year < 1900 || year > 2100) return false;
  if (month !== null && (month < 1 || month > 12)) return false;
  if (day !== null) {
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
      return false;
    }
  }
  return true;
}

function safeCover(value) {
  const cover = String(value ?? "").trim();
  if (!cover) return null;
  let url;
  try {
    url = new URL(cover);
  } catch {
    throw new Error("Il link della copertina non è valido.");
  }
  if (url.protocol !== "https:") throw new Error("La copertina deve usare un link HTTPS.");
  return url.toString();
}

export function normalizeManualAlbum(input) {
  const title = String(input?.title ?? "").trim();
  const artist = String(input?.artist ?? "").trim();
  const kind = String(input?.kind ?? "album").trim().toLowerCase();
  const date = String(input?.date ?? "").trim() || "2026";
  const genre = String(input?.genre ?? "").trim().slice(0, 100);
  if (!title || title.length > 160) throw new Error("Inserisci un titolo (massimo 160 caratteri).");
  if (!artist || artist.length > 120) throw new Error("Inserisci un artista (massimo 120 caratteri).");
  if (!ALLOWED_KINDS.has(kind)) throw new Error("Formato non valido: scegli album, EP o mixtape.");
  if (!isValidDate(date)) throw new Error("La data deve essere nel formato AAAA, AAAA-MM o AAAA-MM-GG.");
  const cover = safeCover(input?.cover);
  const candidate = { title, artist };
  const id = typeof input?.id === "string" && /^manual-[a-zA-Z0-9-]{4,100}$/.test(input.id)
    ? input.id
    : makeId();

  return {
    id,
    key: groupKey(candidate),
    title,
    artist,
    kind,
    date,
    genre,
    cover,
    covers: cover ? [cover] : [],
    source: "manual",
    sources: ["manual"],
    spUrl: null,
    dzUrl: null,
    dcUrl: null,
    mbUrl: null,
    editionsMerged: 1,
    manual: true,
  };
}

export function loadManualAlbums() {
  try {
    const parsed = JSON.parse(localStorage.getItem(MANUAL_STORAGE_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, MAX_MANUAL_ALBUMS).flatMap((item) => {
      try {
        return [normalizeManualAlbum(item)];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

export function saveManualAlbums(albums) {
  try {
    localStorage.setItem(MANUAL_STORAGE_KEY, JSON.stringify(albums.slice(0, MAX_MANUAL_ALBUMS)));
    return true;
  } catch {
    return false;
  }
}

export function parseManualBackup(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Il file non contiene JSON valido.");
  }
  const albums = Array.isArray(parsed)
    ? parsed
    : parsed?.schemaVersion === 1 && Array.isArray(parsed.albums)
      ? parsed.albums
      : null;
  if (!albums) throw new Error("Backup non riconosciuto: atteso un registro rap-2026 versione 1.");
  if (albums.length > MAX_MANUAL_ALBUMS) throw new Error(`Il registro può contenere al massimo ${MAX_MANUAL_ALBUMS} album.`);
  const normalized = [];
  const seenKeys = new Set();
  for (const item of albums) {
    try {
      const album = normalizeManualAlbum(item);
      if (seenKeys.has(album.key)) continue;
      seenKeys.add(album.key);
      normalized.push(album);
    } catch {
      // Le singole righe non valide vengono ignorate senza bloccare tutto il ripristino.
    }
  }
  return normalized;
}

export function serializeManualBackup(albums) {
  return JSON.stringify({ schemaVersion: 1, exportedAt: new Date().toISOString(), albums }, null, 2);
}
