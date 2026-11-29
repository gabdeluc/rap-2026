// scripts/fetch-musicbrainz.js
// Uso: node scripts/fetch-musicbrainz.js
// Richiede Node 18+ (fetch integrato). Il progetto Vite usa gia' "type": "module".

import { mkdir, readFile, writeFile } from "node:fs/promises";

const YEAR = "2026";
// Metti la tua email: MusicBrainz la richiede nello User-Agent
const USER_AGENT = "RapItalia2026/0.1 ( tua-email@example.com )";

// Tag dei sottogeneri da cercare sugli artisti italiani
const TAGS = [
  "hip hop",
  "rap",
  "trap",
  "rage",
  "boom bap",
  "old school hip hop",
  "italian hip hop",
  "underground hip hop",
  "drill",
  "conscious hip hop",
  "jazz rap",
  "old school",
];

// Da tag di MusicBrainz a etichetta del chip nell'app.
// Solo generi convenzionali: Hip Hop, Rap, Trap, Rage, Boom Bap.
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

// I sottogeneri (Trap, Rage, Boom Bap) hanno la precedenza.
// Altrimenti vince il piu' votato tra Rap e Hip Hop; di default "Hip Hop".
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

// MusicBrainz permette ~1 richiesta al secondo
async function mb(path, params) {
  const url = new URL(`https://musicbrainz.org/ws/2/${path}`);
  url.search = new URLSearchParams({ ...params, fmt: "json" }).toString();

  for (let attempt = 1; attempt <= 4; attempt++) {
    await sleep(1100);
    const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
    if (res.ok) return res.json();
    if (res.status === 503 || res.status === 429) {
      console.log(`  rate limit, riprovo (${attempt}/4)...`);
      await sleep(3000 * attempt);
      continue;
    }
    throw new Error(`HTTP ${res.status} su ${url}`);
  }
  throw new Error(`Troppi tentativi falliti su ${url}`);
}

// PASSO A: artisti italiani con i tag scelti (con cache su file)
async function getItalianArtists() {
  const cachePath = "data/artists-v2.json";
  try {
    const cached = JSON.parse(await readFile(cachePath, "utf8"));
    console.log(`Artisti dalla cache: ${cached.length}`);
    return cached;
  } catch {
    // nessuna cache, scarico
  }

  const tagQuery = TAGS.map((t) => `tag:"${t}"`).join(" OR ");
  const query = `country:IT AND (${tagQuery})`;
  const artists = new Map();
  let offset = 0;
  let total = Infinity;

  while (offset < total) {
    const data = await mb("artist", { query, limit: 100, offset });
    total = data.count;
    for (const a of data.artists) {
      artists.set(a.id, {
        id: a.id,
        name: a.name,
        tags: (a.tags ?? []).map((t) => ({ name: t.name, count: t.count })),
      });
    }
    offset += 100;
    console.log(`Artisti trovati: ${artists.size}/${total}`);
  }

  const list = [...artists.values()];
  await mkdir("data", { recursive: true });
  await writeFile(cachePath, JSON.stringify(list, null, 2));
  return list;
}

// PASSO B: per ogni artista, gli album usciti nel 2026
async function getAlbums(artists) {
  const albums = [];
  // uscite degli stessi artisti ma precedenti al 2026: servono a riconoscere
  // (e scartare) ristampe e riedizioni di album vecchi trovate dalle altre fonti
  const older = [];
  for (const [i, artist] of artists.entries()) {
    console.log(`[${i + 1}/${artists.length}] ${artist.name}`);
    const data = await mb("release-group", {
      artist: artist.id,
      type: "album|ep",
      limit: 100,
    });

    for (const rg of data["release-groups"] ?? []) {
      const date = rg["first-release-date"] ?? "";

      // escludo live e compilation
      const secondary = rg["secondary-types"] ?? [];
      if (secondary.includes("Live") || secondary.includes("Compilation")) continue;

      const year = date.slice(0, 4);
      if (year && year < YEAR) {
        older.push({ artist: artist.name, title: rg.title });
        continue;
      }
      if (!date.startsWith(YEAR)) continue;

      // tipo: mixtape se marcato "Mixtape/Street", altrimenti ep o album
      const kind = secondary.includes("Mixtape/Street")
        ? "mixtape"
        : rg["primary-type"] === "EP"
          ? "ep"
          : "album";

      albums.push({
        id: rg.id,
        title: rg.title,
        kind,
        genre: pickGenre(artist.tags),
        artist:
          (rg["artist-credit"] ?? [])
            .map((c) => c.name + (c.joinphrase ?? ""))
            .join("") || artist.name,
        date,
        cover: `https://coverartarchive.org/release-group/${rg.id}/front-500`,
        source: "musicbrainz",
      });
    }
  }
  return { albums, older };
}

const artists = await getItalianArtists();
const { albums, older } = await getAlbums(artists);

await mkdir("data", { recursive: true });
await writeFile("data/older-mb.json", JSON.stringify(older, null, 2));
console.log(`Uscite precedenti al ${YEAR} registrate per i controlli: ${older.length}`);

await mkdir("src/data", { recursive: true });
await writeFile("src/data/albums-raw.json", JSON.stringify(albums, null, 2));
console.log(`Fatto: ${albums.length} album salvati in src/data/albums-raw.json`);