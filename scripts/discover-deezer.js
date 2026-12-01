// scripts/discover-deezer.js
// Uso:
//   node scripts/discover-deezer.js                 scoperta con soglia di default (2 collegamenti)
//   node scripts/discover-deezer.js --min-links 3   piu' severo: un candidato deve comparire
//                                                   tra i correlati di almeno 3 artisti noti
//   node scripts/discover-deezer.js --no-expand     solo gli artisti noti, senza scoperta
//
// Nessuna chiave API: gli endpoint pubblici di Deezer non la richiedono.
//
// Come funziona:
//  1. Artisti noti ("seed"): quelli gia' presenti nel catalogo (src/data/albums.json), la vecchia
//     lista data/artists-v2.json e i nomi in data/seed-artists.txt (uno per riga, facoltativo).
//  2. Per ogni seed legge gli "artisti correlati" di Deezer. Un artista nuovo diventa candidato
//     se compare tra i correlati di almeno N seed (default 2): la scena si raggruppa, quindi chi
//     e' collegato a piu' artisti italiani noti e' molto probabilmente della stessa scena.
//  3. Un candidato entra solo se ha almeno un album del 2026 classificato da Deezer come
//     Rap/Hip Hop. L'elenco completo dei candidati (accettati e scartati) e' in
//     data/deezer-candidates.json, da controllare a occhio.
//  4. Scrive src/data/albums-deezer-discovered.json e data/older-dz-discovered.json,
//     separati da fetch-deezer.js; clean-albums.js unisce entrambe le fonti.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import process from "node:process";
import { fold, primaryArtistName } from "./lib/normalize.js";

const YEAR = "2026";
const API = "https://api.deezer.com";
const RAP_GENRE_ID = 116; // "Rap/Hip Hop" su Deezer
const KEEP_TYPES = new Set(["album", "ep"]); // scarto i singoli
const CACHE_FILE = "data/deezer-cache.json";

const args = process.argv.slice(2);
const NO_EXPAND = args.includes("--no-expand");
const minLinksIdx = args.indexOf("--min-links");
const MIN_LINKS = minLinksIdx >= 0 ? Math.max(1, Number(args[minLinksIdx + 1]) || 2) : 2;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Limite Deezer: ~50 richieste ogni 5 secondi. Resto largo.
async function dz(pathOrUrl, params = {}) {
  const url = pathOrUrl.startsWith("http") ? new URL(pathOrUrl) : new URL(API + pathOrUrl);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  for (let attempt = 1; attempt <= 4; attempt++) {
    await sleep(250);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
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

async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return fallback;
  }
}

// "Kxll Maurx*" / "Liffe (2)" -> nome pulito
const cleanName = (n) => n.replace(/\s*\(\d+\)\s*$/, "").replace(/\*+$/, "").trim();

// --------------------------------------------------------------- cache
const cache = await readJson(CACHE_FILE, { resolved: {}, related: {} });
cache.resolved ??= {};
cache.related ??= {};
async function saveCache() {
  await mkdir("data", { recursive: true });
  await writeFile(CACHE_FILE, JSON.stringify(cache));
}

// --------------------------------------------------------------- 1) artisti noti
const names = new Map(); // nome normalizzato -> nome da cercare
function addName(raw) {
  if (!raw) return;
  const n = cleanName(primaryArtistName(raw));
  if (n && fold(n)) names.set(fold(n), n);
}

for (const a of await readJson("src/data/albums.json", [])) {
  // tutti i nomi del credito: "A, B & C" -> A, B, C
  for (const part of String(a.artist ?? "").split(/\s*[,;&]\s*|\s+(?:feat\.?|ft\.?|x|e)\s+/i)) addName(part);
}
for (const a of await readJson("data/artists-v2.json", [])) addName(a.name);
try {
  for (const line of (await readFile("data/seed-artists.txt", "utf8")).split(/\r?\n/)) {
    if (line.trim() && !line.startsWith("#")) addName(line.trim());
  }
} catch {
  // nessun file
}
console.log(`Nomi di partenza: ${names.size}`);

async function resolve(name) {
  const k = fold(name);
  if (k in cache.resolved) return cache.resolved[k];
  const data = await dz("/search/artist", { q: name, limit: 5 });
  const exact = (data?.data ?? []).filter((a) => fold(a.name) === k);
  const best = exact.sort((a, b) => (b.nb_fan ?? 0) - (a.nb_fan ?? 0))[0];
  cache.resolved[k] = best ? { id: best.id, name: best.name } : null;
  return cache.resolved[k];
}

const artists = new Map(); // id -> { id, name, via }
let done = 0;
for (const name of names.values()) {
  const hit = await resolve(name);
  if (hit && !artists.has(hit.id)) artists.set(hit.id, { id: hit.id, name: hit.name, via: "seed" });
  if (++done % 50 === 0) {
    console.log(`  risolti ${done}/${names.size} nomi`);
    await saveCache();
  }
}
await saveCache();
console.log(`Artisti noti trovati su Deezer: ${artists.size}`);

// --------------------------------------------------------------- 2) espansione con i correlati
const candidates = new Map(); // id -> { id, name, links, from:[] }
if (!NO_EXPAND) {
  const seeds = [...artists.values()];
  for (const [i, seed] of seeds.entries()) {
    if (!(seed.id in cache.related)) {
      const data = await dz(`/artist/${seed.id}/related`, { limit: 50 });
      cache.related[seed.id] = (data?.data ?? []).map((a) => ({ id: a.id, name: a.name }));
    }
    for (const r of cache.related[seed.id]) {
      if (artists.has(r.id)) continue;
      const c = candidates.get(r.id) ?? { id: r.id, name: r.name, links: 0, from: [] };
      c.links++;
      if (c.from.length < 5) c.from.push(seed.name);
      candidates.set(r.id, c);
    }
    if ((i + 1) % 50 === 0) {
      console.log(`  correlati letti per ${i + 1}/${seeds.length} artisti noti`);
      await saveCache();
    }
  }
  await saveCache();
  const eligible = [...candidates.values()].filter((c) => c.links >= MIN_LINKS);
  console.log(`Candidati: ${candidates.size} in totale, ${eligible.length} con almeno ${MIN_LINKS} collegamenti`);
  for (const c of eligible) artists.set(c.id, { id: c.id, name: c.name, via: "related" });
}

// --------------------------------------------------------------- 3) album di ogni artista
async function getArtistAlbums(id) {
  const all = [];
  let next = `${API}/artist/${id}/albums?limit=100`;
  while (next) {
    const data = await dz(next);
    if (!data) break;
    all.push(...(data.data ?? []));
    next = data.next ?? null;
  }
  return all;
}

// Rap/Hip Hop secondo Deezer: genre_id sull'album se c'e', altrimenti dal dettaglio
async function isRapAlbum(album) {
  if (album.genre_id != null && album.genre_id !== -1) return Number(album.genre_id) === RAP_GENRE_ID;
  const detail = await dz(`/album/${album.id}`);
  if (detail?.genre_id != null && detail.genre_id !== -1) return Number(detail.genre_id) === RAP_GENRE_ID;
  return (detail?.genres?.data ?? []).some((g) => g.id === RAP_GENRE_ID);
}

const albums = new Map(); // id -> album
const older = [];
const report = [];
const list = [...artists.values()];

for (const [i, artist] of list.entries()) {
  if (i % 25 === 0) console.log(`[${i + 1}/${list.length}] ${artist.name}  —  album 2026 finora: ${albums.size}`);
  const mine = [];
  for (let a of await getArtistAlbums(artist.id)) {
    if (!KEEP_TYPES.has((a.record_type ?? "").toLowerCase())) continue;
    if (!a.release_date) {
      const detail = await dz(`/album/${a.id}`);
      if (!detail) continue;
      a = { ...a, ...detail };
    }
    const year = a.release_date?.slice(0, 4);
    if (year && year < YEAR) {
      older.push({ artist: artist.name, title: a.title });
      continue;
    }
    if (year === YEAR) mine.push(a);
  }

  let accepted = true;
  if (artist.via === "related") {
    // un candidato entra solo se almeno uno dei suoi album 2026 e' Rap/Hip Hop
    accepted = false;
    let reason = mine.length ? "nessun album 2026 Rap/Hip Hop" : "nessun album 2026";
    for (const a of mine.slice(0, 3)) {
      if (await isRapAlbum(a)) {
        accepted = true;
        reason = "album 2026 Rap/Hip Hop";
        break;
      }
    }
    const c = candidates.get(artist.id);
    report.push({
      name: artist.name,
      id: artist.id,
      links: c?.links ?? 0,
      linkedFrom: c?.from ?? [],
      albums2026: mine.map((a) => a.title),
      accepted,
      reason,
    });
  }

  if (!accepted) continue;
  for (const a of mine) {
    albums.set(a.id, {
      id: `dz-${a.id}`,
      title: a.title,
      kind: (a.record_type ?? "").toLowerCase() === "ep" ? "ep" : "album",
      artist: artist.name,
      date: a.release_date,
      cover: a.cover_xl || a.cover_big || a.cover || null,
      source: "deezer",
      dzUrl: a.link ?? `https://www.deezer.com/album/${a.id}`,
    });
  }
}

await mkdir("src/data", { recursive: true });
await mkdir("data", { recursive: true });
await writeFile("src/data/albums-deezer-discovered.json", JSON.stringify([...albums.values()], null, 2));
await writeFile("data/older-dz-discovered.json", JSON.stringify(older, null, 2));
report.sort((a, b) => b.links - a.links);
await writeFile("data/deezer-candidates.json", JSON.stringify(report, null, 2));

const acceptedCand = report.filter((r) => r.accepted && r.albums2026.length);
console.log(`\nAlbum/EP del ${YEAR} su Deezer: ${albums.size} (da ${list.length} artisti)`);
console.log(`Uscite precedenti registrate (per le ristampe): ${older.length}`);
if (!NO_EXPAND) {
  console.log(`Candidati nuovi accettati con album 2026: ${acceptedCand.length}`);
  for (const r of acceptedCand.slice(0, 15)) {
    console.log(`  + ${r.name}  (collegamenti: ${r.links}, es. ${r.linkedFrom.slice(0, 2).join(", ")})`);
  }
  console.log("  Elenco completo, anche scartati: data/deezer-candidates.json");
}
console.log("Salvati src/data/albums-deezer-discovered.json e data/older-dz-discovered.json.");
console.log("Ora lancia:  node scripts/clean-albums.js");
