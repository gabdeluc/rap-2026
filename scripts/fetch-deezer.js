// scripts/fetch-deezer.js
// Uso: node scripts/fetch-deezer.js
// Richiede Node 18+. Nessuna chiave API: gli endpoint pubblici del catalogo Deezer
// non la richiedono.
//
// Parte dagli artisti italiani gia' trovati da fetch-musicbrainz.js
// (data/artists-v2.json) e cerca su Deezer i loro album/EP usciti nel 2026.
// Output: src/data/albums-deezer.json

import { mkdir, readFile, writeFile } from "node:fs/promises";

const YEAR = "2026";
const API = "https://api.deezer.com";
const KEEP_TYPES = new Set(["album", "ep"]); // scarto i singoli

// --- stessa logica dei generi di fetch-musicbrainz.js ---
const SPECIFIC_MAP = {
  "boom bap": "Boom Bap",
  "old school hip hop": "Boom Bap",
  "old school": "Boom Bap",
  trap: "Trap",
  drill: "Trap",
  rage: "Rage",
};
const GENERIC_MAP = {
  rap: "Rap",
  "hip hop": "Hip Hop",
  "italian hip hop": "Hip Hop",
};
function pickGenre(tags = []) {
  const byVotes = (map) =>
    tags
      .filter((t) => map[t.name.toLowerCase()])
      .sort((a, b) => b.count - a.count);
  const specific = byVotes(SPECIFIC_MAP);
  if (specific.length) return SPECIFIC_MAP[specific[0].name.toLowerCase()];
  const generic = byVotes(GENERIC_MAP);
  if (generic.length) return GENERIC_MAP[generic[0].name.toLowerCase()];
  return "Hip Hop";
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function norm(s) {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

// Limite Deezer: ~50 richieste ogni 5 secondi. Resto largo (1 ogni ~250 ms).
async function dz(pathOrUrl, params = {}) {
  const url = pathOrUrl.startsWith("http")
    ? new URL(pathOrUrl)
    : new URL(API + pathOrUrl);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

  for (let attempt = 1; attempt <= 4; attempt++) {
    await sleep(250);
    let data;
    try {
      const res = await fetch(url);
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      data = await res.json();
    } catch (err) {
      console.log(`  errore di rete (${err.message}), riprovo ${attempt}/4...`);
      await sleep(2000 * attempt);
      continue;
    }
    // Deezer risponde spesso 200 con un oggetto "error" (code 4 = quota superata)
    if (data?.error) {
      if (data.error.code === 4) {
        console.log("  quota superata, aspetto 6 secondi...");
        await sleep(6000);
        continue;
      }
      return null; // altri errori: salto questa richiesta
    }
    return data;
  }
  return null;
}

// Trova l'artista su Deezer: nome identico (ignorando accenti e punteggiatura),
// se ce ne sono piu' di uno vince quello con piu' fan.
async function findDeezerArtist(name) {
  const data = await dz("/search/artist", { q: name, limit: 5 });
  const candidates = (data?.data ?? []).filter((a) => norm(a.name) === norm(name));
  if (!candidates.length) return null;
  return candidates.sort((a, b) => (b.nb_fan ?? 0) - (a.nb_fan ?? 0))[0];
}

// Tutti gli album dell'artista (con paginazione)
async function getArtistAlbums(artistId) {
  const all = [];
  let next = `${API}/artist/${artistId}/albums?limit=100`;
  while (next) {
    const data = await dz(next);
    if (!data) break;
    all.push(...(data.data ?? []));
    next = data.next ?? null;
  }
  return all;
}

const artists = JSON.parse(await readFile("data/artists-v2.json", "utf8"));
console.log(`Artisti da controllare su Deezer: ${artists.length}`);

const albums = [];
const older = []; // uscite precedenti al 2026, per scartare le ristampe
const notFound = [];

for (const [i, artist] of artists.entries()) {
  console.log(`[${i + 1}/${artists.length}] ${artist.name}`);
  const dzArtist = await findDeezerArtist(artist.name);
  if (!dzArtist) {
    notFound.push(artist.name);
    continue;
  }

  for (let album of await getArtistAlbums(dzArtist.id)) {
    if (!KEEP_TYPES.has((album.record_type ?? "").toLowerCase())) continue;

    // se la lista non porta la data, la chiedo al dettaglio dell'album
    if (!album.release_date) {
      const detail = await dz(`/album/${album.id}`);
      if (!detail) continue;
      album = { ...album, ...detail };
    }

    const year = album.release_date?.slice(0, 4);
    if (year && year < YEAR) {
      older.push({ artist: artist.name, title: album.title });
      continue;
    }
    if (!album.release_date?.startsWith(YEAR)) continue;

    albums.push({
      id: `dz-${album.id}`,
      title: album.title,
      kind: album.record_type.toLowerCase() === "ep" ? "ep" : "album",
      genre: pickGenre(artist.tags),
      artist: artist.name,
      date: album.release_date,
      cover: album.cover_xl || album.cover_big || album.cover || null,
      source: "deezer",
      dzUrl: album.link ?? `https://www.deezer.com/album/${album.id}`,
    });
  }
}

await mkdir("data", { recursive: true });
await writeFile("data/older-dz.json", JSON.stringify(older, null, 2));
await mkdir("src/data", { recursive: true });
await writeFile("src/data/albums-deezer.json", JSON.stringify(albums, null, 2));

console.log(`\nFatto: ${albums.length} album/EP del ${YEAR} trovati su Deezer.`);
console.log(`Artisti non trovati su Deezer (nome non identico o assenti): ${notFound.length}`);
if (notFound.length) console.log(notFound.slice(0, 30).join(", ") + (notFound.length > 30 ? ", ..." : ""));
console.log("Salvato in src/data/albums-deezer.json");