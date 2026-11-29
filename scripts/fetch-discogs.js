// scripts/fetch-discogs.js
// Uso: node scripts/fetch-discogs.js
// Richiede Node 18+ e un token personale Discogs nel file .env:
//   DISCOGS_TOKEN=il_tuo_token
// (il token si genera su discogs.com/settings/developers; .env NON va su GitHub)
//
// Cerca su Discogs le uscite genere "Hip Hop", paese "Italy", anno 2026.
// Output: src/data/albums-discogs.json

import { mkdir, readFile, writeFile } from "node:fs/promises";
import process from "node:process";

const YEAR = "2026";
const API = "https://api.discogs.com";
const USER_AGENT = "RapItalia2026/0.1 +https://portfdev.vercel.app";

// --- lettura del token da .env (senza dipendenze) ---
async function loadToken() {
  if (process.env.DISCOGS_TOKEN) return process.env.DISCOGS_TOKEN;
  try {
    const env = await readFile(".env", "utf8");
    const line = env.split(/\r?\n/).find((l) => l.startsWith("DISCOGS_TOKEN="));
    if (line) return line.slice("DISCOGS_TOKEN=".length).trim().replace(/^["']|["']$/g, "");
  } catch {
    // nessun .env
  }
  return null;
}

const TOKEN = await loadToken();
if (!TOKEN) {
  console.error("Manca DISCOGS_TOKEN. Crea un file .env con: DISCOGS_TOKEN=il_tuo_token");
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Limite con token: 60 richieste al minuto -> 1 ogni ~1,1 secondi
async function discogs(path, params = {}) {
  const url = new URL(API + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

  for (let attempt = 1; attempt <= 4; attempt++) {
    await sleep(1100);
    let res;
    try {
      res = await fetch(url, {
        headers: {
          "User-Agent": USER_AGENT,
          Authorization: `Discogs token=${TOKEN}`,
        },
      });
    } catch (err) {
      console.log(`  errore di rete (${err.message}), riprovo ${attempt}/4...`);
      await sleep(3000 * attempt);
      continue;
    }
    if (res.status === 429) {
      console.log("  limite raggiunto, aspetto 60 secondi...");
      await sleep(60000);
      continue;
    }
    if (res.status === 401) {
      console.error("Token non valido (401). Controlla DISCOGS_TOKEN nel .env.");
      process.exit(1);
    }
    if (res.status === 404) return null;
    if (!res.ok) {
      console.log(`  HTTP ${res.status} su ${path}, riprovo ${attempt}/4...`);
      await sleep(3000 * attempt);
      continue;
    }
    return res.json();
  }
  return null;
}

// --- da stili Discogs alle tue etichette ---
// Hip Hop, Rap, Trap, Rage, Boom Bap. Mappatura approssimativa.
const STYLE_MAP = {
  "boom bap": "Boom Bap",
  trap: "Trap",
  drill: "Trap",
  "pop rap": "Rap",
  gangsta: "Rap",
  "hardcore hip-hop": "Rap",
  conscious: "Rap",
  "cloud rap": "Rap",
};
function pickGenre(styles = []) {
  for (const s of styles) {
    const hit = STYLE_MAP[s.toLowerCase()];
    if (hit) return hit;
  }
  return "Hip Hop";
}

// "Artista (2) - Titolo" -> { artist, title }
function splitTitle(full) {
  const i = full.indexOf(" - ");
  if (i === -1) return { artist: "", title: full.trim() };
  const artist = full.slice(0, i).replace(/\s\(\d+\)$/, "").trim();
  return { artist, title: full.slice(i + 3).trim() };
}

// Descrizioni del formato: la ricerca le da' sia in "formats" (oggetti) sia in
// "format" (testi). Le leggo entrambe per non perdere informazioni.
function formatWords(r) {
  const fromObjects = (r.formats ?? []).flatMap((f) => [f.name, ...(f.descriptions ?? [])]);
  const fromStrings = Array.isArray(r.format) ? r.format : [];
  return [...fromObjects, ...fromStrings].filter(Boolean).map((d) => String(d).toLowerCase());
}

// Formato: mixtape / ep / album; null se e' un singolo (da scartare)
function kindFromFormats(r) {
  const words = formatWords(r);
  if (words.includes("single") || words.includes("maxi-single")) return null;
  if (words.includes("mixtape")) return "mixtape";
  if (words.includes("ep")) return "ep";
  return "album";
}

// Ristampe e riedizioni: indicate nelle descrizioni del formato
function isReissue(r) {
  const words = formatWords(r);
  return ["reissue", "repress", "remastered", "reissued"].some((w) => words.includes(w));
}

// 1) ricerca paginata
async function searchAll() {
  const results = [];
  let page = 1;
  let pages = 1;
  while (page <= pages && page <= 100) {
    const data = await discogs("/database/search", {
      type: "release",
      genre: "Hip Hop",
      country: "Italy",
      year: YEAR,
      per_page: 100,
      page,
    });
    if (!data) break;
    pages = data.pagination?.pages ?? 1;
    results.push(...(data.results ?? []));
    console.log(`Ricerca: pagina ${page}/${pages} (${results.length} risultati)`);
    page++;
  }
  return results;
}

// 2) per le uscite con "master": controllo l'anno del master per scartare le ristampe
//    di album usciti prima del 2026 (cache su file, cosi' si puo' rilanciare)
async function masterYears(masterIds) {
  const cachePath = "data/discogs-masters.json";
  let cache = {};
  try {
    cache = JSON.parse(await readFile(cachePath, "utf8"));
  } catch {
    // nessuna cache
  }
  const todo = masterIds.filter((id) => cache[id] == null);
  console.log(`Master da controllare: ${todo.length} (gia' in cache: ${masterIds.length - todo.length})`);

  for (const [i, id] of todo.entries()) {
    const m = await discogs(`/masters/${id}`);
    // se la richiesta fallisce non salvo nulla: verra' riprovata al prossimo lancio
    if (m) cache[id] = m.year > 0 ? String(m.year) : "unknown";
    if ((i + 1) % 25 === 0 || i === todo.length - 1) {
      console.log(`  master ${i + 1}/${todo.length}`);
      await mkdir("data", { recursive: true });
      await writeFile(cachePath, JSON.stringify(cache, null, 2));
    }
  }
  return cache;
}

const results = await searchAll();

const masterIds = [
  ...new Set(results.map((r) => r.master_id).filter((id) => id && id > 0)),
];
const years = await masterYears(masterIds);

const albums = [];
let skippedReissues = 0;
let skippedSingles = 0;

for (const r of results) {
  const kind = kindFromFormats(r);
  if (!kind) {
    skippedSingles++;
    continue;
  }
  if (isReissue(r)) {
    skippedReissues++;
    continue;
  }
  if (r.master_id > 0) {
    const y = years[r.master_id];
    if (y && y !== "unknown" && y !== YEAR) {
      skippedReissues++;
      continue;
    }
  }

  const { artist, title } = splitTitle(r.title ?? "");
  if (!artist || !title) continue;
  if (/^various$/i.test(artist)) continue;

  albums.push({
    id: `dc-${r.master_id > 0 ? "m" + r.master_id : "r" + r.id}`,
    title,
    kind,
    genre: pickGenre(r.style),
    artist,
    date: String(r.year ?? YEAR), // la ricerca da' solo l'anno
    cover: r.cover_image && !r.cover_image.includes("spacer.gif") ? r.cover_image : null,
    source: "discogs",
    dcUrl: r.uri ? `https://www.discogs.com${r.uri}` : null,
  });
}

await mkdir("src/data", { recursive: true });
await writeFile("src/data/albums-discogs.json", JSON.stringify(albums, null, 2));

console.log(`\nFatto: ${albums.length} uscite salvate.`);
console.log(`Scartati: ${skippedSingles} singoli, ${skippedReissues} ristampe di album precedenti al ${YEAR}.`);
console.log("Salvato in src/data/albums-discogs.json");