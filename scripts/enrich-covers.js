// scripts/enrich-covers.js
// Uso: node scripts/enrich-covers.js   (da lanciare DOPO clean-albums.js)
// Per gli album senza copertina Deezer, cerca su Deezer (gratis, senza chiave)
// la copertina e la aggiunge in cima alle alternative. Deezer indica anche se
// l'uscita e' un singolo: in quel caso viene tolta dal catalogo. I risultati restano in
// data/covers-cache.json: rilanciando, le ricerche gia' fatte non si ripetono.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { baseTitle, primaryArtist, primaryArtistName } from "./lib/normalize.js";

const FILE = "src/data/albums.json";
const CACHE_FILE = "data/covers-cache.json";
const API = "https://api.deezer.com";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function dz(path, params) {
  const url = new URL(API + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  for (let attempt = 1; attempt <= 4; attempt++) {
    await sleep(250);
    try {
      const res = await fetch(url);
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data?.error) {
        if (data.error.code === 4) {
          console.log("  quota superata, aspetto 6 secondi...");
          await sleep(6000);
          continue;
        }
        return null;
      }
      return data;
    } catch (err) {
      console.log(`  errore di rete (${err.message}), riprovo ${attempt}/4...`);
      await sleep(2000 * attempt);
    }
  }
  return null;
}

let albums = JSON.parse(await readFile(FILE, "utf8"));
let cache = {};
try {
  cache = JSON.parse(await readFile(CACHE_FILE, "utf8"));
} catch {
  // nessuna cache
}

// gli album gia' trovati su Spotify o Deezer hanno copertina e tipo affidabili
const todo = albums.filter(
  (a) => !(a.sources ?? []).some((s) => s === "deezer" || s === "spotify"),
);
console.log(`Album senza Deezer/Spotify da controllare: ${todo.length} su ${albums.length}`);

let found = 0;
for (const [i, album] of todo.entries()) {
  const cached = cache[album.key];
  // voci salvate da una versione precedente (senza recordType): le rifaccio
  if (!(album.key in cache) || (cached && !("recordType" in cached))) {
    const artist = primaryArtistName(album.artist).replace(/"/g, "");
    const title = album.title.replace(/"/g, "");
    const data = await dz("/search/album", { q: `artist:"${artist}" album:"${title}"`, limit: 5 });
    const matches = (data?.data ?? []).filter(
      (r) =>
        primaryArtist(r.artist?.name ?? "") === primaryArtist(album.artist) &&
        baseTitle(r.title) === baseTitle(album.title),
    );
    // se esistono sia un singolo sia un album con lo stesso titolo, vale l'album
    const hit = matches.find((r) => r.record_type !== "single") ?? matches[0];
    cache[album.key] = hit
      ? {
          cover: hit.cover_xl || hit.cover_big || hit.cover || null,
          dzUrl: hit.link ?? null,
          recordType: hit.record_type ?? "unknown",
          nbTracks: hit.nb_tracks ?? null,
        }
      : null;
    if ((i + 1) % 20 === 0) console.log(`  ${i + 1}/${todo.length}`);
  }

  const entry = cache[album.key];
  if (entry?.cover) {
    album.covers = [entry.cover, ...(album.covers ?? []).filter((c) => c !== entry.cover)];
    album.cover = album.covers[0];
    album.dzUrl = album.dzUrl ?? entry.dzUrl;
    found++;
  }
}

// tolgo i singoli riconosciuti da Deezer
const singles = albums.filter((a) => cache[a.key]?.recordType === "single");
albums = albums.filter((a) => cache[a.key]?.recordType !== "single");

await mkdir("data", { recursive: true });
await writeFile(CACHE_FILE, JSON.stringify(cache, null, 2));
await writeFile(FILE, JSON.stringify(albums, null, 2));

const stillNone = albums.filter((a) => !a.covers?.length).length;
console.log(`\nCopertine trovate su Deezer: ${found} su ${todo.length}`);
console.log(`Album ancora senza nessuna copertina: ${stillNone}`);
if (singles.length) {
  console.log(`\nSingoli rimossi (${singles.length}):`);
  for (const a of singles.slice(0, 40)) console.log(`  - ${a.artist} — ${a.title}`);
  if (singles.length > 40) console.log(`  ... e altri ${singles.length - 40}`);
}
console.log(`Aggiornato ${FILE}`);