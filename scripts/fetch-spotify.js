// scripts/fetch-spotify.js
// Uso: node scripts/fetch-spotify.js
// Richiede Node 18+ e, nel file .env:
//   SPOTIFY_CLIENT_ID=...
//   SPOTIFY_CLIENT_SECRET=...
// (si ottengono creando un'app su developer.spotify.com/dashboard;
//  l'account proprietario deve avere Spotify Premium attivo)
//
// Passo A: trova artisti italiani cercando per genere su Spotify e risolve
//          anche gli artisti gia' trovati dalle altre fonti (data/artists-v2.json).
// Passo B: per ogni artista legge album ed EP, tiene quelli del 2026 e registra
//          quelli precedenti (data/older-sp.json) per riconoscere le ristampe.
// Output: src/data/albums-spotify.json

import { Buffer } from "node:buffer";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import process from "node:process";
import { fold } from "./lib/normalize.js";

const YEAR = "2026";
const MARKET = "IT";

// Generi Spotify da cercare. Se un nome non esiste torna 0 artisti: lo vedrai
// nel riepilogo e puoi toglierlo o aggiungerne altri.
const GENRES = [
  "italian hip hop",
  "italian trap",
  "italian underground hip hop",
  "italian drill",
];

// La ricerca in modalita' sviluppo restituisce al massimo 10 risultati per
// richiesta e arriva fino all'offset 1000.
const SEARCH_PAGE = 10;
const MAX_OFFSET = 990;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- credenziali da .env ---
async function loadEnv() {
  const env = { ...process.env };
  try {
    for (const line of (await readFile(".env", "utf8")).split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !(m[1] in env)) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch {
    // nessun .env
  }
  return env;
}

const env = await loadEnv();
const CLIENT_ID = env.SPOTIFY_CLIENT_ID;
const CLIENT_SECRET = env.SPOTIFY_CLIENT_SECRET;
if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error(
    "Mancano SPOTIFY_CLIENT_ID e/o SPOTIFY_CLIENT_SECRET nel file .env (nella radice del progetto).",
  );
  process.exit(1);
}

// --- token (client credentials: basta per il catalogo pubblico) ---
let token = null;
let tokenExpiresAt = 0;

async function getToken(force = false) {
  if (!force && token && Date.now() < tokenExpiresAt - 60_000) return token;
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  if (!res.ok) {
    console.error(`Token non ottenuto (HTTP ${res.status}). Controlla Client ID e Client Secret.`);
    process.exit(1);
  }
  const data = await res.json();
  token = data.access_token;
  tokenExpiresAt = Date.now() + data.expires_in * 1000;
  return token;
}

// path relativo (/search) oppure URL completo (campo "next" delle risposte)
async function spotify(pathOrUrl, params = {}) {
  const url = pathOrUrl.startsWith("http")
    ? new URL(pathOrUrl)
    : new URL("https://api.spotify.com/v1" + pathOrUrl);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

  for (let attempt = 1; attempt <= 5; attempt++) {
    await sleep(120);
    let res;
    try {
      res = await fetch(url, { headers: { Authorization: `Bearer ${await getToken()}` } });
    } catch (err) {
      console.log(`  errore di rete (${err.message}), riprovo ${attempt}/5...`);
      await sleep(2000 * attempt);
      continue;
    }
    if (res.status === 429) {
      const wait = Number(res.headers.get("retry-after") ?? 5) + 1;
      console.log(`  troppe richieste, aspetto ${wait} secondi...`);
      await sleep(wait * 1000);
      continue;
    }
    if (res.status === 401) {
      await getToken(true);
      continue;
    }
    if (res.status === 403) {
      console.error(
        "Spotify risponde 403: in modalita' sviluppo l'app funziona solo se il proprietario ha Premium ATTIVO " +
          "(se la prova gratuita e' scaduta l'app smette di funzionare).",
      );
      process.exit(1);
    }
    if (res.status === 404) return null;
    if (!res.ok) {
      console.log(`  HTTP ${res.status} su ${url.pathname}, riprovo ${attempt}/5...`);
      await sleep(2000 * attempt);
      continue;
    }
    return res.json();
  }
  return null;
}

// --- Passo A: artisti ---
async function searchArtists(q) {
  const found = [];
  for (let offset = 0; offset <= MAX_OFFSET; offset += SEARCH_PAGE) {
    const data = await spotify("/search", { q, type: "artist", limit: SEARCH_PAGE, offset });
    const items = data?.artists?.items ?? [];
    found.push(...items);
    if (items.length < SEARCH_PAGE || !data.artists.next) break;
  }
  return found;
}

const artists = new Map(); // id -> { id, name }

for (const genre of GENRES) {
  const items = await searchArtists(`genre:"${genre}"`);
  for (const a of items) artists.set(a.id, { id: a.id, name: a.name });
  console.log(`Genere "${genre}": ${items.length} artisti (totale unici: ${artists.size})`);
}

// artisti gia' trovati dalle altre fonti, risolti per nome esatto
try {
  const known = JSON.parse(await readFile("data/artists-v2.json", "utf8"));
  const already = new Set([...artists.values()].map((a) => fold(a.name)));
  let added = 0;
  for (const [i, k] of known.entries()) {
    if (already.has(fold(k.name))) continue;
    const data = await spotify("/search", {
      q: `artist:"${k.name.replace(/"/g, "")}"`,
      type: "artist",
      limit: 5,
    });
    const hit = (data?.artists?.items ?? []).find((a) => fold(a.name) === fold(k.name));
    if (hit && !artists.has(hit.id)) {
      artists.set(hit.id, { id: hit.id, name: hit.name });
      added++;
    }
    if ((i + 1) % 25 === 0) console.log(`  risolti ${i + 1}/${known.length} artisti noti`);
  }
  console.log(`Artisti noti aggiunti da altre fonti: ${added}`);
} catch {
  console.log("(data/artists-v2.json non trovato: salto gli artisti delle altre fonti)");
}

// --- Passo B: album e EP ---
// Spotify chiama "single" anche gli EP: 1-3 tracce = singolo (scartato),
// 4 o piu' = EP. Per gli "album" non cambia nulla.
function kindOf(a) {
  if (a.album_type === "album") return "album";
  return (a.total_tracks ?? 0) >= 4 ? "ep" : null;
}

async function getArtistAlbums(id) {
  const all = [];
  let next = null;
  let first = true;
  while (first || next) {
    const data = first
      ? await spotify(`/artists/${id}/albums`, {
          include_groups: "album,single",
          market: MARKET,
          limit: 50,
        })
      : await spotify(next);
    first = false;
    if (!data) break;
    all.push(...(data.items ?? []));
    next = data.next ?? null;
  }
  return all;
}

const albums = new Map(); // id -> album (un album in collaborazione compare per piu' artisti)
const older = [];
const list = [...artists.values()];

for (const [i, artist] of list.entries()) {
  if ((i + 1) % 10 === 0 || i === 0) console.log(`[${i + 1}/${list.length}] ${artist.name}`);
  for (const a of await getArtistAlbums(artist.id)) {
    const kind = kindOf(a);
    if (!kind) continue;
    const year = (a.release_date ?? "").slice(0, 4);
    if (year && year < YEAR) {
      older.push({ artist: artist.name, title: a.name });
      continue;
    }
    if (year !== YEAR) continue;

    if (albums.has(a.id)) continue; // gia' vista tramite un altro artista

    albums.set(a.id, {
      id: `sp-${a.id}`,
      title: a.name,
      kind,
      artist: (a.artists ?? []).map((x) => x.name).join(", ") || artist.name,
      date: a.release_date,
      cover: a.images?.[0]?.url ?? null,
      source: "spotify",
      spUrl: a.external_urls?.spotify ?? null,
    });
  }
}

await mkdir("data", { recursive: true });
await writeFile("data/older-sp.json", JSON.stringify(older, null, 2));
await mkdir("src/data", { recursive: true });
await writeFile("src/data/albums-spotify.json", JSON.stringify([...albums.values()], null, 2));

console.log(`\nFatto: ${albums.size} album/EP del ${YEAR} su Spotify, da ${list.length} artisti.`);
console.log(`Uscite precedenti al ${YEAR} registrate per i controlli: ${older.length}`);
console.log("Salvato in src/data/albums-spotify.json");