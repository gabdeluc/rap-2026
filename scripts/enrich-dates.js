// scripts/enrich-dates.js
// Arricchisce automaticamente le date parziali già presenti in src/data/albums.json.
// Usa Client Credentials Spotify; non modifica direttamente i dati delle fonti.
// Le correzioni certe vengono salvate in data/album-overrides.json e applicate
// da scripts/clean-albums.js.
//
// Uso:
//   node scripts/enrich-dates.js          usa cache recente e arricchisce i candidati
//   node scripts/enrich-dates.js --force  ignora la cache e ricontrolla
//
// Richiede nel file .env:
//   SPOTIFY_CLIENT_ID=...
//   SPOTIFY_CLIENT_SECRET=...

import { Buffer } from "node:buffer";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import process from "node:process";
import { baseTitle, groupKey, primaryArtist } from "./lib/normalize.js";

const INPUT = "src/data/albums.json";
const OVERRIDES_FILE = "data/album-overrides.json";
const CACHE_FILE = "data/spotify-date-cache.json";
const REVIEW_FILE = "data/date-review.json";
const MARKET = "IT";
const CACHE_TTL_DAYS = 30;
const REQUEST_GAP_MS = 300;
const force = process.argv.includes("--force");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function loadEnv() {
  const env = { ...process.env };
  try {
    for (const line of (await readFile(".env", "utf8")).split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (match && !(match[1] in env)) {
        env[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
      }
    }
  } catch {
    // Le credenziali possono essere definite solo nell'ambiente.
  }
  return env;
}

async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return fallback;
  }
}

function precision(date) {
  if (/^\d{4}$/.test(date ?? "")) return 4;
  if (/^\d{4}-\d{2}$/.test(date ?? "")) return 7;
  if (/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) return 10;
  return 0;
}

function quoteFilter(value) {
  return String(value ?? "").replace(/["\\]/g, "").trim();
}

const env = await loadEnv();
const clientId = env.SPOTIFY_CLIENT_ID;
const clientSecret = env.SPOTIFY_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error("Mancano SPOTIFY_CLIENT_ID e/o SPOTIFY_CLIENT_SECRET nel file .env.");
  process.exit(1);
}

let token;
let tokenExpiresAt = 0;
async function getToken(refresh = false) {
  if (!refresh && token && Date.now() < tokenExpiresAt - 60_000) return token;
  const response = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(`${clientId}:${clientSecret}`).toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Token Spotify non ottenuto: HTTP ${response.status}`);
  const data = await response.json();
  token = data.access_token;
  tokenExpiresAt = Date.now() + data.expires_in * 1000;
  return token;
}

async function spotifySearch(q) {
  const url = new URL("https://api.spotify.com/v1/search");
  url.searchParams.set("q", q);
  url.searchParams.set("type", "album");
  url.searchParams.set("market", MARKET);
  url.searchParams.set("limit", "10");

  for (let attempt = 1; attempt <= 5; attempt++) {
    await sleep(REQUEST_GAP_MS);
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${await getToken()}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 401) {
      await getToken(true);
      continue;
    }
    if (response.status === 429) {
      const waitSeconds = Number(response.headers.get("retry-after") ?? 5) + 1;
      console.log(`  Limite Spotify: attendo ${waitSeconds}s.`);
      await sleep(waitSeconds * 1000);
      continue;
    }
    if (!response.ok) {
      if (attempt === 5) throw new Error(`Ricerca Spotify fallita: HTTP ${response.status}`);
      await sleep(attempt * 1500);
      continue;
    }
    return response.json();
  }
  throw new Error("Troppi tentativi falliti nella ricerca Spotify.");
}

const albums = await readJson(INPUT, null);
if (!Array.isArray(albums)) {
  console.error(`Non trovo un catalogo JSON valido in ${INPUT}. Esegui prima clean-albums.js.`);
  process.exit(1);
}

const overrides = await readJson(OVERRIDES_FILE, []);
const overrideByKey = new Map(overrides.map((item) => [item.key, item]));
const cache = await readJson(CACHE_FILE, {});
const review = [];
let checked = 0;
let added = 0;
let skipped = 0;
const now = Date.now();

for (const album of albums) {
  const key = album.key || groupKey(album);
  const currentDate = String(album.date ?? "");
  if (!key || precision(currentDate) >= 10) continue;

  const existingOverride = overrideByKey.get(key);
  if (existingOverride?.locked || precision(existingOverride?.date) >= 10) continue;

  const cached = cache[key];
  const cacheIsFresh = cached?.checkedAt &&
    now - Date.parse(cached.checkedAt) < CACHE_TTL_DAYS * 24 * 60 * 60 * 1000;
  if (!force && cacheIsFresh && ["match", "review"].includes(cached.status)) {
    if (cached.status === "match" && precision(cached.date) > precision(currentDate)) {
      overrideByKey.set(key, {
        key,
        date: cached.date,
        dateSource: "Spotify Web API",
        dateSourceUrl: cached.url ?? null,
        automatic: true,
      });
      added++;
    } else if (cached.status !== "match") {
      review.push({ key, artist: album.artist, title: album.title, date: currentDate, reason: cached.reason });
    }
    skipped++;
    continue;
  }

  const artist = String(album.artist ?? "").split(/\s+(?:feat\.?|ft\.?|featuring|con|with|x|e|and|&|\+)\s+|\s*[,;/]\s*/i)[0].trim();
  const query = `album:"${quoteFilter(album.title)}" artist:"${quoteFilter(artist)}"`;
  checked++;
  console.log(`[${checked}] ${artist} — ${album.title} (${currentDate})`);

  try {
    const data = await spotifySearch(query);
    const results = data?.albums?.items ?? [];
    const exact = results.filter((candidate) => {
      const titleMatches = baseTitle(candidate.name ?? "") === baseTitle(album.title ?? "");
      const artistMatches = (candidate.artists ?? []).some(
        (candidateArtist) => primaryArtist(candidateArtist.name ?? "") === primaryArtist(artist),
      );
      return titleMatches && artistMatches;
    });

    const currentYear = currentDate.slice(0, 4);
    const fullDates = [...new Set(exact
      .map((candidate) => candidate.release_date)
      .filter((date) => precision(date) === 10 && date.startsWith(currentYear)))];

    if (fullDates.length === 1) {
      const match = exact.find((candidate) => candidate.release_date === fullDates[0]);
      const entry = {
        key,
        date: fullDates[0],
        dateSource: "Spotify Web API",
        dateSourceUrl: match?.external_urls?.spotify ?? null,
        automatic: true,
      };
      overrideByKey.set(key, entry);
      cache[key] = { checkedAt: new Date().toISOString(), status: "match", date: entry.date, url: entry.dateSourceUrl };
      added++;
      console.log(`  Data completa trovata: ${entry.date}`);
    } else {
      const reason = exact.length === 0
        ? "Nessuna corrispondenza esatta artista+titolo su Spotify"
        : fullDates.length === 0
          ? "Corrispondenza trovata, ma Spotify non restituisce una data completa nello stesso anno"
          : `Risultati esatti con date discordanti: ${fullDates.join(", ")}`;
      cache[key] = { checkedAt: new Date().toISOString(), status: "review", reason };
      review.push({ key, artist: album.artist, title: album.title, date: currentDate, reason, spotifyMatches: exact.map((item) => ({ title: item.name, artists: (item.artists ?? []).map((a) => a.name), date: item.release_date, url: item.external_urls?.spotify })) });
      console.log(`  Da verificare: ${reason}`);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    cache[key] = { checkedAt: new Date().toISOString(), status: "error", reason };
    review.push({ key, artist: album.artist, title: album.title, date: currentDate, reason });
    console.log(`  Errore: ${reason}`);
  }
}

await mkdir("data", { recursive: true });
await writeFile(OVERRIDES_FILE, JSON.stringify([...overrideByKey.values()], null, 2) + "\n");
await writeFile(CACHE_FILE, JSON.stringify(cache, null, 2) + "\n");
await writeFile(REVIEW_FILE, JSON.stringify(review, null, 2) + "\n");

console.log(`\nDate controllate: ${checked}; date complete aggiunte/aggiornate: ${added}; cache riutilizzate: ${skipped}; da verificare: ${review.length}.`);
console.log(`Correzioni: ${OVERRIDES_FILE}`);
console.log(`Casi da verificare: ${REVIEW_FILE}`);
