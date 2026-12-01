// scripts/sync-spotify.js
// Uso:
//   node scripts/sync-spotify.js              sincronizza (riprende da dove era arrivato)
//   node scripts/sync-spotify.js --force      ricontrolla tutti gli artisti
//   node scripts/sync-spotify.js --no-discover  salta la ricerca per genere
//   node scripts/sync-spotify.js --rescan-genres riscopre i generi senza forzare tutti gli artisti
//   node scripts/sync-spotify.js --deep       ricerca approfondita (molte piu' richieste)
//   node scripts/sync-spotify.js --use-known  parte anche da data/artists-v2.json (i vecchi 191)
//   node scripts/sync-spotify.js --standalone scrive direttamente src/data/albums.json (di solito NON serve)
//   node scripts/sync-spotify.js --diagnose   prova alcune ricerche e mostra cosa risponde Spotify
//   node scripts/sync-spotify.js --rebuild    rigenera albums.json dai dati salvati, senza rete
//
// Richiede Node 18+ e nel file .env:
//   SPOTIFY_CLIENT_ID=...
//   SPOTIFY_CLIENT_SECRET=...
// (app creata su developer.spotify.com/dashboard; il proprietario deve avere Premium attivo)
//
// Come funziona:
//  1. Insieme di partenza: la ricerca di BRANI con il filtro genre: (es. "italian hip hop")
//     restituisce brani di artisti di quel genere; i loro artisti entrano nell'elenco.
//     (Spotify non mostra piu' i generi nei dati degli artisti, e genre + anno insieme non
//     restituisce risultati: per questo si parte dal solo genere.)
//     Facoltativi: data/seed-artists.txt (nomi forzati) e, con --use-known, data/artists-v2.json.
//  2. Per ogni artista legge album ed EP: tiene quelli del 2026 e ricorda le uscite
//     precedenti (servono a riconoscere le ristampe).
//  3. Dagli album 2026 legge le tracce: i collaboratori entrano solo se la ricerca con
//     genre: + artist: li riconosce come rap italiano.
//  4. Tutto viene salvato in data/spotify-db.json (si puo' interrompere e rilanciare)
//     e src/data/albums.json viene rigenerato alla fine.

import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import process from "node:process";
import {
  baseTitle,
  fold,
  groupKey,
  isEditionTitle,
  levenshtein,
  primaryArtist,
} from "./lib/normalize.js";

const YEAR = "2026";
const MARKET = "IT";
const DB_FILE = "data/spotify-db.json";
const SOURCE_FILE = "src/data/albums-spotify.json"; // letto da clean-albums.js
const OLDER_FILE = "data/older-sp.json"; // letto da clean-albums.js (riconosce le ristampe)
const OUTPUT = "src/data/albums.json"; // solo con --standalone
const MAX_AGE_DAYS = 7; // un artista controllato da meno di 7 giorni non si ricontrolla
const REQUEST_GAP_MS = 200; // ~5 richieste al secondo: Spotify ha abbassato i limiti
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_WAIT_S = 90; // se Spotify chiede di aspettare di piu', mi fermo e salvo
const SAVE_EVERY = 10;

// Nomi reali dei generi su Spotify (non "italian trap" / "italian drill", che non esistono).
// Un genere senza risultati viene segnalato nel riepilogo.
const GENRE_QUERIES = [
  "italian hip hop",
  "trap italiana",
  "italian underground hip hop",
  "rap napoletano",
  "drill italiana",
  "rap italiano old school",
];

const args = new Set(process.argv.slice(2));
const FORCE = args.has("--force");
const RESCAN_GENRES = args.has("--rescan-genres");
const NO_DISCOVER = args.has("--no-discover");
const REBUILD = args.has("--rebuild");
const DEEP = args.has("--deep");
const USE_KNOWN = args.has("--use-known");
const DIAGNOSE = args.has("--diagnose");
const STANDALONE = args.has("--standalone");

// parole comuni per "scavare" oltre il tetto di 1000 risultati per ricerca (solo con --deep)
const DEEP_TERMS = [
  "il", "la", "di", "e", "non", "mi", "che", "un", "per", "con", "senza", "notte", "vita",
  "amore", "soldi", "strada", "sole", "mai", "tutto", "niente", "sempre", "oggi", "casa",
  "citta", "fuoco", "oro", "sangue", "luna", "cielo", "rosso",
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

class StopError extends Error {}

// ---------------------------------------------------------------- stato
let db = { version: 1, sweepVersion: 2, poolDoneAt: null, validGenres: [], artists: {}, rejected: {}, albums: {}, older: {} };

async function loadDb() {
  try {
    const loaded = JSON.parse(await readFile(DB_FILE, "utf8"));
    db = { ...db, ...loaded };
    // Le ricerche per genere salvate da versioni precedenti si fermavano alla prima pagina
    // corta: le rifaccio una volta con la versione corretta.
    if ((loaded.sweepVersion ?? 1) < 2) {
      db.sweptGenres = [];
      db.validGenres = [];
      db.sweepVersion = 2;
      log("Lo stato salvato viene da una versione precedente: rifaccio la ricerca per genere.");
    }
    log(
      `Stato caricato: ${Object.keys(db.artists).length} artisti, ${Object.keys(db.albums).length} album 2026 gia' trovati.`,
    );
  } catch {
    log("Nessuno stato precedente: parto da zero.");
  }
}

async function saveDb() {
  await mkdir("data", { recursive: true });
  await writeFile(DB_FILE, JSON.stringify(db));
}

// ---------------------------------------------------------------- credenziali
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

let CLIENT_ID;
let CLIENT_SECRET;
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
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new StopError(`Token non ottenuto (HTTP ${res.status}). Controlla Client ID e Client Secret nel .env.`);
  }
  const data = await res.json();
  token = data.access_token;
  tokenExpiresAt = Date.now() + data.expires_in * 1000;
  return token;
}

// ---------------------------------------------------------------- richieste
// Ritorna { status, data }. Errori 400 NON vengono ritentati (non servirebbe):
// si riporta il messaggio di Spotify e decide chi chiama.
async function request(pathOrUrl, params = {}) {
  const url = pathOrUrl.startsWith("http")
    ? new URL(pathOrUrl)
    : new URL("https://api.spotify.com/v1" + pathOrUrl);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

  for (let attempt = 1; attempt <= 4; attempt++) {
    await sleep(REQUEST_GAP_MS);
    let res;
    try {
      res = await fetch(url, {
        headers: { Authorization: `Bearer ${await getToken()}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      log(`  nessuna risposta (${err.name === "TimeoutError" ? "timeout" : err.message}), riprovo ${attempt}/4...`);
      await sleep(2000 * attempt);
      continue;
    }

    if (res.status === 429) {
      const wait = Number(res.headers.get("retry-after") ?? 5) + 1;
      if (wait > MAX_WAIT_S) {
        const when = new Date(Date.now() + wait * 1000).toLocaleTimeString("it-IT");
        throw new StopError(
          `Spotify chiede di aspettare ${Math.round(wait / 60)} minuti. Salvo e mi fermo: rilancia dopo le ${when}.`,
        );
      }
      log(`  troppe richieste, aspetto ${wait} secondi...`);
      await sleep(wait * 1000);
      continue;
    }
    if (res.status === 401) {
      await getToken(true);
      continue;
    }
    if (res.status === 403) {
      throw new StopError(
        "Spotify risponde 403: l'app in modalita' sviluppo funziona solo con Premium ATTIVO sull'account proprietario.",
      );
    }
    if (res.status === 404) {
      log(`  HTTP 404 su ${url.pathname}`);
      return { status: 404, data: null };
    }
    if (res.status === 400) {
      let message = "";
      try {
        message = (await res.json())?.error?.message ?? "";
      } catch {
        // corpo non leggibile
      }
      log(`  HTTP 400 su ${url.pathname}${message ? ` — "${message}"` : ""}`);
      return { status: 400, data: null, message };
    }
    if (!res.ok) {
      log(`  HTTP ${res.status} su ${url.pathname}, riprovo ${attempt}/4...`);
      await sleep(2000 * attempt);
      continue;
    }
    return { status: res.status, data: await res.json() };
  }
  return { status: 0, data: null };
}

// Dopo le modifiche di febbraio 2026 Spotify ha abbassato i limiti per pagina
// (anche su endpoint non annunciati). Parto da 50 e scendo finche' non viene accettato.
function adaptiveLimit() {
  const steps = [50, 20, 10, 5];
  let i = 0;
  return {
    get value() {
      return steps[i];
    },
    lower() {
      if (i >= steps.length - 1) return false;
      i++;
      log(`  limite per pagina abbassato a ${steps[i]}`);
      return true;
    },
  };
}
const albumsLimit = adaptiveLimit();
const tracksLimit = adaptiveLimit();

// ---------------------------------------------------------------- artisti
// Spotify non restituisce piu' i generi nei dati degli artisti (arrivano vuoti), quindi il
// genere non si legge dall'artista: si usa il filtro genre: della ricerca di brani.
function addArtist(id, name, via) {
  if (db.artists[id]) return false;
  db.artists[id] = { id, name, checkedAt: null, via };
  return true;
}

// ---------------------------------------------------------------- passo 1: insieme di partenza
// Il filtro genre: funziona sui BRANI. Il primo artista di ogni brano restituito entra
// nell'insieme di partenza; se l'album del brano e' del 2026 viene registrato subito.
async function sweepGenre(query, { stopWhenDry = false } = {}) {
  let seen = 0;
  let newArtists = 0;
  let newAlbums = 0;
  let dryPages = 0;
  let total = null;
  let pages = 0;
  for (let offset = 0; offset <= 990; offset += 10) {
    const res = await request("/search", { q: query, type: "track", limit: 10, offset });
    if (res.status !== 200) break; // 400 oltre un certo offset: finisco qui
    const items = res.data?.tracks?.items ?? [];
    total = res.data?.tracks?.total ?? total;
    pages++;
    let pageNew = 0;
    for (const t of items) {
      seen++;
      const primary = t.artists?.[0];
      if (!primary) continue;
      if (addArtist(primary.id, primary.name, "genre")) {
        newArtists++;
        pageNew++;
      }
      if (t.album && recordAlbum(t.album, primary.name)) newAlbums++;
    }
    if (!items.length || !res.data.tracks.next) break;
    dryPages = pageNew === 0 ? dryPages + 1 : 0;
    if (stopWhenDry && dryPages >= 3) break;
  }
  return { seen, newArtists, newAlbums, total, pages };
}

async function discoverByGenre() {
  const swept = new Set(db.sweptGenres ?? []);
  for (const genre of GENRE_QUERIES) {
    if (!FORCE && !DEEP && !RESCAN_GENRES && swept.has(genre)) continue; // gia' fatto, salvo scansione esplicita
    const base = `genre:"${genre}"`;
    const r = await sweepGenre(base);
    if (r.seen > 0) swept.add(genre);
    log(
      `Genere "${genre}": ${r.seen} brani letti in ${r.pages} pagine (Spotify ne dichiara ${r.total ?? "?"}), ` +
        `${r.newArtists} artisti nuovi, ${r.newAlbums} album 2026` +
        (r.seen === 0 ? "  <- nessun risultato: nome del genere non valido?" : ""),
    );
    await saveDb();

    if (DEEP && r.seen > 0) {
      let artists = 0;
      let albums = 0;
      for (const term of DEEP_TERMS) {
        const d = await sweepGenre(`${base} ${term}`, { stopWhenDry: true });
        artists += d.newArtists;
        albums += d.newAlbums;
      }
      log(`  ricerca approfondita "${genre}": altri ${artists} artisti e ${albums} album 2026`);
      await saveDb();
    }
  }
  db.sweptGenres = [...swept];
  db.validGenres = [...swept];
  db.poolDoneAt = new Date().toISOString();
  if (!swept.size) log("Nessun genere ha dato risultati: lancia --diagnose per vedere cosa risponde Spotify.");
  await saveDb();
}

async function resolveByName(name, requireGenre) {
  const res = await request("/search", {
    q: `artist:"${name.replace(/"/g, "")}"`,
    type: "artist",
    limit: 5,
  });
  const exact = (res.data?.artists?.items ?? []).filter((a) => fold(a.name) === fold(name));
  if (!exact.length) return null;
  if (!requireGenre) return exact[0];
  for (const a of exact) if (await verifyArtist(a.id, a.name)) return a;
  return null;
}

async function addSeedFile(file, requireGenre, via) {
  let names;
  try {
    const raw = await readFile(file, "utf8");
    names = file.endsWith(".json")
      ? JSON.parse(raw).map((a) => a.name)
      : raw.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  } catch {
    return;
  }
  const known = new Set(Object.values(db.artists).map((a) => fold(a.name)));
  let added = 0;
  for (const [i, name] of names.entries()) {
    if (known.has(fold(name))) continue;
    const hit = await resolveByName(name, requireGenre);
    if (hit && addArtist(hit.id, hit.name, via)) added++;
    if ((i + 1) % 25 === 0) log(`  ${file}: ${i + 1}/${names.length}`);
  }
  log(`${file}: ${added} artisti aggiunti`);
  await saveDb();
}

// ---------------------------------------------------------------- passo 2: album di un artista
// Spotify chiama "single" anche gli EP: 1-3 tracce = singolo (scartato), 4+ = EP.
function kindOf(a) {
  if (a.album_type === "album") return "album";
  return (a.total_tracks ?? 0) >= 4 ? "ep" : null;
}

async function getArtistAlbums(id) {
  const all = [];
  let res;
  do {
    res = await request(`/artists/${id}/albums`, {
      include_groups: "album,single",
      market: MARKET,
      limit: albumsLimit.value,
    });
  } while (res.status === 400 && albumsLimit.lower());

  while (res.status === 200 && res.data) {
    all.push(...(res.data.items ?? []));
    if (!res.data.next) break;
    res = await request(res.data.next);
  }
  return all;
}

// registra un album (oggetto Spotify): 2026 -> catalogo, precedente -> memoria delle ristampe.
// true se e' un album 2026 nuovo.
function recordAlbum(a, fallbackArtistName) {
  const kind = kindOf(a);
  if (!kind) return false;
  // stesso credito usato per gli album 2026, cosi' le chiavi coincidono
  const credit = (a.artists ?? []).map((x) => x.name).join(", ") || fallbackArtistName;
  const year = (a.release_date ?? "").slice(0, 4);
  if (year && year < YEAR) {
    db.older[groupKey({ artist: credit, title: a.name })] = 1;
    return false;
  }
  if (year !== YEAR || db.albums[a.id]) return false;
  db.albums[a.id] = {
    id: `sp-${a.id}`,
    spId: a.id,
    title: a.name,
    kind,
    artist: credit,
    artistCredits: (a.artists ?? []).map((x) => ({ id: x.id, name: x.name })),
    date: a.release_date,
    cover: a.images?.[0]?.url ?? null,
    spUrl: a.external_urls?.spotify ?? null,
    tracksChecked: false,
  };
  return true;
}

async function processArtist(artist) {
  for (const a of await getArtistAlbums(artist.id)) recordAlbum(a, artist.name);
  artist.checkedAt = new Date().toISOString();
}

// ---------------------------------------------------------------- passo 3: featuring
// Un artista nuovo entra solo se e' verificabile come rap italiano: la ricerca di brani con
// genre: + artist: deve restituire un suo brano. La verifica viene provata prima su alcuni
// artisti dell'insieme di partenza; se non funziona i featuring non vengono aggiunti.
let verifyState = "unknown"; // "ok" | "broken"

async function verifyArtist(id, name) {
  if (verifyState === "broken") return false;
  const genres = db.validGenres?.length ? db.validGenres : GENRE_QUERIES;
  for (const genre of genres) {
    const res = await request("/search", {
      q: `genre:"${genre}" artist:"${name.replace(/"/g, "")}"`,
      type: "track",
      limit: 10,
    });
    const found = (res.data?.tracks?.items ?? []).some((t) => (t.artists ?? []).some((a) => a.id === id));
    if (found) return true;
  }
  return false;
}

async function selfTestVerify() {
  const sample = Object.values(db.artists).filter((a) => a.via === "genre").slice(0, 3);
  if (!sample.length) {
    verifyState = "broken";
    return;
  }
  let ok = 0;
  for (const a of sample) if (await verifyArtist(a.id, a.name)) ok++;
  verifyState = ok >= Math.ceil(sample.length / 2) ? "ok" : "broken";
  log(
    verifyState === "ok"
      ? "Verifica dei featuring: funzionante."
      : "Verifica dei featuring: NON funziona, i featuring non verranno aggiunti (usa data/seed-artists.txt).",
  );
}

// true se l'artista e' nuovo ed e' stato verificato come rap italiano
async function considerArtist(id, name, via = "feature") {
  if (db.artists[id] || db.rejected[id] || verifyState !== "ok") return false;
  if (await verifyArtist(id, name)) return addArtist(id, name, via);
  db.rejected[id] = 1;
  return false;
}

async function getTrackArtists(albumId) {
  const found = new Map();
  let res;
  do {
    res = await request(`/albums/${albumId}/tracks`, { market: MARKET, limit: tracksLimit.value });
  } while (res.status === 400 && tracksLimit.lower());

  while (res.status === 200 && res.data) {
    for (const t of res.data.items ?? []) for (const a of t.artists ?? []) found.set(a.id, a.name);
    if (!res.data.next) break;
    res = await request(res.data.next);
  }
  return found;
}

async function discoverFeatures() {
  if (verifyState !== "ok") return;
  const before = Object.keys(db.artists).length;
  for (const album of Object.values(db.albums)) {
    if (album.tracksChecked) continue;
    const people = new Map((album.artistCredits ?? []).map((c) => [c.id, c.name]));
    for (const [id, name] of await getTrackArtists(album.spId)) people.set(id, name);
    for (const [id, name] of people) await considerArtist(id, name);
    album.tracksChecked = true;
  }
  const added = Object.keys(db.artists).length - before;
  if (added) log(`Artisti nuovi trovati tra i featuring: ${added}`);
}

function printOrigins() {
  const by = {};
  for (const a of Object.values(db.artists)) by[a.via] = (by[a.via] ?? 0) + 1;
  const label = {
    genre: "ricerca per genere (brani)",
    feature: "featuring verificati",
    seed: "seed-artists.txt",
    known: "vecchia lista (--use-known)",
  };
  log("\nOrigine degli artisti:");
  for (const [via, n] of Object.entries(by)) log(`  - ${label[via] ?? via}: ${n}`);
}

// ---------------------------------------------------------------- output
function buildAlbums() {
  const groups = new Map();
  for (const a of Object.values(db.albums)) {
    const key = groupKey(a);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(a);
  }

  const out = [];
  const reissues = [];
  for (const [key, items] of groups) {
    if (db.older[key]) {
      reissues.push(`${items[0].artist} — ${items[0].title}`);
      continue;
    }
    const chosen = [...items].sort((a, b) => {
      const da = isEditionTitle(a.title) ? 1 : 0;
      const db_ = isEditionTitle(b.title) ? 1 : 0;
      return da !== db_ ? db_ - da : b.title.length - a.title.length;
    })[0];

    const dates = items.map((i) => i.date).filter(Boolean);
    const full = dates.filter((d) => d.length === 10).sort();
    const date = full[0] ?? dates.sort((x, y) => y.length - x.length || x.localeCompare(y))[0];

    const covers = [...new Set(items.map((i) => i.cover).filter(Boolean))];
    out.push({
      id: chosen.id,
      key,
      title: chosen.title,
      artist: chosen.artist,
      kind: chosen.kind,
      date,
      cover: covers[0] ?? null,
      covers,
      sources: ["spotify"],
      spUrl: items.find((i) => i.spUrl)?.spUrl ?? null,
      dzUrl: null,
      dcUrl: null,
      mbUrl: null,
      editionsMerged: items.length,
    });
  }
  out.sort((a, b) => b.date.localeCompare(a.date));
  return { out, reissues };
}

function reportAndWrite({ out, reissues }) {
  // possibili doppioni rimasti: stesso artista, titoli quasi uguali
  const byArtist = new Map();
  for (const a of out) {
    const k = primaryArtist(a.artist);
    if (!byArtist.has(k)) byArtist.set(k, []);
    byArtist.get(k).push(a);
  }
  const similar = [];
  for (const list of byArtist.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const x = baseTitle(list[i].title);
        const y = baseTitle(list[j].title);
        const longest = Math.max(x.length, y.length);
        const contained = Math.min(x.length, y.length) >= 5 && (x.includes(y) || y.includes(x));
        if (contained || (longest > 0 && 1 - levenshtein(x, y) / longest >= 0.8)) {
          similar.push(`${list[i].artist}: "${list[i].title}"  ~  "${list[j].title}"`);
        }
      }
    }
  }

  log(`\nAlbum e EP del ${YEAR} nel catalogo: ${out.length}`);
  if (reissues.length) {
    log(`Esclusi perche' esiste una versione precedente al ${YEAR} (${reissues.length}):`);
    for (const r of reissues.slice(0, 30)) log("  - " + r);
  }
  if (similar.length) {
    log(`Possibili doppioni da controllare (${similar.length}):`);
    for (const s of similar.slice(0, 30)) log("  - " + s);
  }
  const partial = out.filter((a) => a.date.length < 10).length;
  if (partial) log(`${partial} album hanno solo anno o mese (data incompleta).`);
}

async function writeOutput() {
  if (!Object.keys(db.albums).length) {
    log("\nNessun album nello stato salvato: non scrivo nessun file.");
    return;
  }

  if (STANDALONE) {
    const built = buildAlbums();
    await mkdir("src/data", { recursive: true });
    await writeFile(OUTPUT, JSON.stringify(built.out, null, 2));
    reportAndWrite(built);
    log(`Salvato in ${OUTPUT}`);
    return;
  }

  // Modalita' normale: Spotify e' una fonte come le altre. L'unione, i doppioni, le
  // ristampe e le date le gestisce clean-albums.js.
  const source = Object.values(db.albums).map((a) => ({
    id: a.id,
    title: a.title,
    kind: a.kind,
    artist: a.artist,
    date: a.date,
    cover: a.cover,
    source: "spotify",
    spUrl: a.spUrl,
  }));
  const older = Object.keys(db.older).map((key) => {
    const [artist, title] = key.split("|");
    return { artist, title };
  });
  await mkdir("src/data", { recursive: true });
  await mkdir("data", { recursive: true });
  await writeFile(SOURCE_FILE, JSON.stringify(source, null, 2));
  await writeFile(OLDER_FILE, JSON.stringify(older, null, 2));
  log(`\nAlbum e EP del ${YEAR} trovati su Spotify: ${source.length}`);
  log(`Uscite precedenti registrate (per le ristampe): ${older.length}`);
  log(`Salvati ${SOURCE_FILE} e ${OLDER_FILE}.`);
  log("Ora lancia:  node scripts/clean-albums.js   (unisce Spotify alle altre fonti e rigenera albums.json)");
}

// ---------------------------------------------------------------- diagnosi
async function diagnose() {
  log("DIAGNOSI: provo alcune ricerche e stampo cosa risponde Spotify.\n");

  const show = (type, data) => {
    const items = data?.[`${type}s`]?.items ?? [];
    if (!items.length) return "   (nessun risultato)";
    return items
      .slice(0, 3)
      .map((x) => {
        if (type === "artist") return `   - ${x.name}  generi: [${(x.genres ?? []).join(", ")}]`;
        if (type === "album") return `   - ${x.name} — ${(x.artists ?? []).map((a) => a.name).join(", ")} (${x.release_date}, ${x.album_type})`;
        return `   - ${x.name} — ${(x.artists ?? []).map((a) => a.name).join(", ")} | album: ${x.album?.name} (${x.album?.release_date})`;
      })
      .join("\n");
  };

  const probes = [
    ["1. Artista per nome", { q: 'artist:"Fabri Fibra"', type: "artist", limit: 5 }],
    ["2. Artisti, genere italian hip hop", { q: 'genre:"italian hip hop"', type: "artist", limit: 5 }],
    ["3. Artisti, genere hip hop (generico)", { q: 'genre:"hip hop"', type: "artist", limit: 5 }],
    ["4. Artisti, genere rap italiano", { q: 'genre:"rap italiano"', type: "artist", limit: 5 }],
    ["5. Album 2026 (qualsiasi genere)", { q: "year:2026", type: "album", limit: 5, market: MARKET }],
    ["6. Brani, genere + anno", { q: 'genre:"italian hip hop" year:2026', type: "track", limit: 5 }],
    ["7. Brani, solo genere", { q: 'genre:"italian hip hop"', type: "track", limit: 5 }],
    ["8. Brani, testo libero + anno", { q: "trap year:2026", type: "track", limit: 5 }],
    ["9. Brani, genere + artista", { q: 'genre:"italian hip hop" artist:"Fabri Fibra"', type: "track", limit: 5 }],
    ["10. Brani, genere trap italiana", { q: 'genre:"trap italiana"', type: "track", limit: 5 }],
    ["11. Brani, genere italian underground hip hop", { q: 'genre:"italian underground hip hop"', type: "track", limit: 5 }],
    ["12. Brani, genere drill italiana", { q: 'genre:"drill italiana"', type: "track", limit: 5 }],
    ["13. Brani, genere + anno 2022", { q: 'genre:"italian hip hop" year:2022', type: "track", limit: 5 }],
    ["14. Brani, genere + anno 2025", { q: 'genre:"italian hip hop" year:2025', type: "track", limit: 5 }],
  ];

  let firstArtistId = null;
  for (const [label, params] of probes) {
    const res = await request("/search", params);
    log(`${label}\n   query: ${params.q}  ->  HTTP ${res.status}${res.message ? ` — "${res.message}"` : ""}`);
    if (res.status === 200) {
      log(show(params.type, res.data));
      if (!firstArtistId && params.type === "artist") firstArtistId = res.data?.artists?.items?.[0]?.id ?? null;
    }
    log("");
  }

  if (firstArtistId) {
    for (const limit of [50, 20, 10, 5]) {
      const res = await request(`/artists/${firstArtistId}/albums`, {
        include_groups: "album,single",
        market: MARKET,
        limit,
      });
      log(`15. Album di un artista (limit=${limit})  ->  HTTP ${res.status}${res.message ? ` — "${res.message}"` : ""}`);
      if (res.status === 200) {
        log(`   ${res.data?.items?.length ?? 0} album in questa pagina, totale ${res.data?.total ?? "?"}`);
        break;
      }
    }
  }
  log("\nFine diagnosi.");
}

// ---------------------------------------------------------------- main
function isDue(artist, doneThisRun) {
  if (doneThisRun.has(artist.id)) return false;
  if (FORCE || !artist.checkedAt) return true;
  return (Date.now() - Date.parse(artist.checkedAt)) / 86_400_000 >= MAX_AGE_DAYS;
}

async function main() {
  await loadDb();

  if (REBUILD) {
    await writeOutput();
    if (!STANDALONE) {
      execFileSync(process.execPath, ["scripts/clean-albums.js"], { stdio: "inherit" });
    }
    return;
  }

  const env = await loadEnv();
  CLIENT_ID = env.SPOTIFY_CLIENT_ID;
  CLIENT_SECRET = env.SPOTIFY_CLIENT_SECRET;
  if (!CLIENT_ID || !CLIENT_SECRET) {
    throw new StopError("Mancano SPOTIFY_CLIENT_ID e/o SPOTIFY_CLIENT_SECRET nel file .env.");
  }

  if (DIAGNOSE) {
    await diagnose();
    return;
  }

  // Ctrl+C: salvo prima di uscire
  process.on("SIGINT", async () => {
    log("\nInterrotto: salvo lo stato...");
    await saveDb();
    process.exit(130);
  });

  if (!NO_DISCOVER) await discoverByGenre();
  await selfTestVerify();
  await addSeedFile("data/seed-artists.txt", false, "seed");
  if (USE_KNOWN) await addSeedFile("data/artists-v2.json", true, "known");
  printOrigins();

  const doneThisRun = new Set();
  let sinceSave = 0;

  for (;;) {
    const pending = Object.values(db.artists).filter((a) => isDue(a, doneThisRun));
    if (!pending.length) break;
    log(`\nArtisti da controllare: ${pending.length} (totale ${Object.keys(db.artists).length})`);

    for (const [i, artist] of pending.entries()) {
      if (i % 10 === 0) log(`[${i + 1}/${pending.length}] ${artist.name}  —  album 2026 finora: ${Object.keys(db.albums).length}`);
      await processArtist(artist);
      doneThisRun.add(artist.id);
      if (++sinceSave >= SAVE_EVERY) {
        await saveDb();
        sinceSave = 0;
      }
    }
    await discoverFeatures(); // puo' aggiungere artisti: il ciclo li riprende
    await saveDb();
  }
  printOrigins();
}

try {
  await main();
} catch (err) {
  if (err instanceof StopError) {
    console.error("\n" + err.message);
  } else {
    console.error("\nErrore imprevisto:", err);
  }
  process.exitCode = 1;
  await saveDb();
  console.log("Stato salvato: rilanciando lo script riparte da qui.");
}

if (!REBUILD && !DIAGNOSE) await writeOutput();
