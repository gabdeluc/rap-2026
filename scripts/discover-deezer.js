// scripts/discover-deezer.js
// Uso:
//   node scripts/discover-deezer.js                 scoperta con soglia di default (2 collegamenti)
//   node scripts/discover-deezer.js --min-links 3   piu' severo: un candidato deve comparire
//                                                   tra i correlati di almeno 3 artisti noti
//   node scripts/discover-deezer.js --rounds 3      quanti giri di espansione (default 2): gli artisti
//                                                   accettati in un giro diventano "noti" nel successivo
//   node scripts/discover-deezer.js --no-playlists  non usa le playlist come prova (solo correlati)
//   node scripts/discover-deezer.js --no-expand     solo gli artisti noti, senza scoperta
//
// Nessuna chiave API: gli endpoint pubblici di Deezer non la richiedono.
//
// Come funziona:
//  1. Artisti noti ("seed"): quelli gia' presenti nel catalogo (src/data/albums.json), la vecchia
//     lista data/artists-v2.json e i nomi in data/seed-artists.txt (uno per riga, facoltativo).
//  2. Prove di appartenenza al mercato italiano, per trovare artisti nuovi:
//       - collegamenti: quanti artisti noti hanno il candidato tra i "correlati" di Deezer;
//       - playlist: in quante playlist italiane di rap/trap/hip hop compare (ricerca di
//         playlist per parole come "rap italiano", "trap italiana", "nuove uscite rap"...).
//  3. Un candidato entra solo se ha almeno un album 2026 classificato da Deezer come Rap/Hip Hop
//     E prove sufficienti di essere del mercato italiano: 3 collegamenti, oppure 2 playlist,
//     oppure 2 collegamenti + 1 playlist. Chi non le ha viene scartato e segnalato.
//  4. VERIFICA DEL PAESE (MusicBrainz): se l'artista risulta di un paese diverso dall'Italia
//     (es. Francia, Belgio) viene scartato anche con molti collegamenti; se non risulta da nessuna
//     parte resta ammesso solo con prove forti. Vale anche per i nomi di partenza presi dal catalogo.
//  5. Solo gli artisti italiani "sicuri" (paese IT oppure almeno 2 playlist) fanno da base per
//     scoprirne altri nel giro successivo (--rounds): cosi' gli errori non si moltiplicano.
//  5. Scrive src/data/albums-deezer-discovered.json e data/older-dz-discovered.json; l'elenco di
//     tutti i candidati (accettati e scartati) e' in data/deezer-candidates.json.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import process from "node:process";
import { baseTitle, fold, primaryArtistName } from "./lib/normalize.js";

const YEAR = "2026";
const API = "https://api.deezer.com";
const RAP_GENRE_ID = 116; // "Rap/Hip Hop" su Deezer
const KEEP_TYPES = new Set(["album", "ep"]); // scarto i singoli
const CACHE_FILE = "data/deezer-cache.json";

const args = process.argv.slice(2);
const NO_EXPAND = args.includes("--no-expand");
const NO_PLAYLISTS = args.includes("--no-playlists");
const roundsIdx = args.indexOf("--rounds");
const ROUNDS = roundsIdx >= 0 ? Math.max(1, Number(args[roundsIdx + 1]) || 2) : 2;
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

// --------------------------------------------------------------- paese dell'artista (MusicBrainz)
// "it" = paese Italia, "foreign" = tutti i risultati di un altro paese, "unknown" = non trovato,
// senza paese oppure ambiguo (omonimi di paesi diversi). Un errore di rete non si salva in cache.
const MB_UA = "RapItalia2026/0.1 ( https://portfdev.vercel.app )";
async function mbLookup(name) {
  const k = fold(name);
  if (k in cache.mb) return cache.mb[k];
  await sleep(1100); // MusicBrainz: circa 1 richiesta al secondo
  try {
    const url = new URL("https://musicbrainz.org/ws/2/artist");
    url.searchParams.set("query", `artist:"${name.replace(/"/g, "")}"`);
    url.searchParams.set("fmt", "json");
    url.searchParams.set("limit", "5");
    const res = await fetch(url, { headers: { "User-Agent": MB_UA }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) {
      if (res.status === 503 || res.status === 429) await sleep(5000);
      return { status: "unknown", country: null };
    }
    const data = await res.json();
    const same = (data.artists ?? []).filter((a) => fold(a.name) === k && (a.score ?? 0) >= 90);
    const countries = [...new Set(same.map((a) => a.country).filter(Boolean))];
    let result = { status: "unknown", country: countries[0] ?? null };
    if (countries.length && countries.every((c) => c === "IT")) result = { status: "it", country: "IT" };
    else if (countries.length && countries.every((c) => c !== "IT")) result = { status: "foreign", country: countries[0] };
    cache.mb[k] = result;
    return result;
  } catch {
    return { status: "unknown", country: null };
  }
}

// --------------------------------------------------------------- cache
const cache = await readJson(CACHE_FILE, { resolved: {}, related: {} });
cache.resolved ??= {};
cache.related ??= {};
cache.playlistSearch ??= {};
cache.playlistTracks ??= {};
cache.dateLookup ??= {};
cache.mb ??= {};
async function saveCache() {
  await mkdir("data", { recursive: true });
  await writeFile(CACHE_FILE, JSON.stringify(cache));
}

// --------------------------------------------------------------- 1) artisti noti
const names = new Map(); // nome normalizzato -> nome da cercare
const trustedNames = new Set(); // nomi di cui mi fido: vecchia lista MusicBrainz e seed-artists.txt
function addName(raw, trusted = false) {
  if (!raw) return;
  const n = cleanName(primaryArtistName(raw));
  if (!n || !fold(n)) return;
  names.set(fold(n), n);
  if (trusted) trustedNames.add(fold(n));
}

for (const a of await readJson("src/data/albums.json", [])) {
  // tutti i nomi del credito: "A, B & C" -> A, B, C
  for (const part of String(a.artist ?? "").split(/\s*[,;&]\s*|\s+(?:feat\.?|ft\.?|x|e)\s+/i)) addName(part);
}
for (const a of await readJson("data/artists-v2.json", [])) addName(a.name, true);
try {
  for (const line of (await readFile("data/seed-artists.txt", "utf8")).split(/\r?\n/)) {
    if (line.trim() && !line.startsWith("#")) addName(line.trim(), true);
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
  if (hit && !artists.has(hit.id)) {
    artists.set(hit.id, { id: hit.id, name: hit.name, via: "seed", trusted: trustedNames.has(fold(name)) });
  }
  if (++done % 50 === 0) {
    console.log(`  risolti ${done}/${names.size} nomi`);
    await saveCache();
  }
}
await saveCache();
console.log(`Artisti noti trovati su Deezer: ${artists.size}`);

// I nomi presi dal catalogo possono contenere errori dei lanci precedenti: li verifico.
// Solo un paese diverso dall'Italia li fa scartare; "it" li rende sicuri.
const expanding = new Set(); // artisti che possono far scoprire altri artisti
const droppedSeeds = [];
{
  const toCheck = [...artists.values()].filter((a) => !a.trusted);
  console.log(`Verifica del paese per ${toCheck.length} artisti del catalogo (MusicBrainz, ~1 al secondo)...`);
  for (const [i, a] of toCheck.entries()) {
    const r = await mbLookup(a.name);
    if (r.status === "foreign") {
      artists.delete(a.id);
      droppedSeeds.push(`${a.name} (${r.country})`);
    } else if (r.status === "it") {
      a.trusted = true;
    }
    if ((i + 1) % 40 === 0) {
      console.log(`  verificati ${i + 1}/${toCheck.length}`);
      await saveCache();
    }
  }
  await saveCache();
  for (const a of artists.values()) expanding.add(a.id);
  console.log(`Artisti noti scartati perche' non italiani: ${droppedSeeds.length}` +
    (droppedSeeds.length ? ` (es. ${droppedSeeds.slice(0, 8).join(", ")})` : ""));
}

// --------------------------------------------------------------- album di un artista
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
const accepted = new Map(artists); // artisti "noti": i seed e i candidati accettati
const examined = new Set(artists.keys()); // artisti gia' valutati (accettati o scartati)

// Legge album ed EP di un artista. I seed entrano sempre; un candidato entra solo se ha
// almeno un album 2026 Rap/Hip Hop. Ritorna true se l'artista e' accettato.
async function processArtist(artist, candidate = null, round = 0) {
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

  let ok = true;
  if (candidate) {
    ok = false;
    let reason = mine.length ? "nessun album 2026 Rap/Hip Hop" : "nessun album 2026";
    for (const a of mine.slice(0, 3)) {
      if (await isRapAlbum(a)) {
        ok = true;
        reason = "album 2026 Rap/Hip Hop";
        break;
      }
    }
    report.push({
      name: artist.name,
      id: artist.id,
      round,
      links: candidate.links,
      playlists: candidate.playlists ?? 0,
      linkedFrom: candidate.from,
      albums2026: mine.map((a) => a.title),
      accepted: ok,
      reason,
    });
  }

  // verifica del paese: un artista di un altro paese non entra, anche se il genere e' giusto
  if (ok && candidate) {
    const r = await mbLookup(artist.name);
    if (r.status === "foreign") {
      ok = false;
      report[report.length - 1].accepted = false;
      report[report.length - 1].reason = `MusicBrainz: paese ${r.country}`;
    } else if (r.status === "it") {
      artist.confirmedIt = true;
    }
    report[report.length - 1].country = r.country;
  }

  if (!ok) return false;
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
  return true;
}

// --------------------------------------------------------------- playlist italiane
// Ricerche di playlist pubbliche legate al rap/trap/hip hop italiano. Un artista che compare in
// piu' playlist diverse e' con buona probabilita' della scena italiana.
const PLAYLIST_QUERIES = [
  "rap italiano", "trap italiana", "hip hop italiano", "rap italiano nuove uscite",
  "nuove uscite rap", "rap italiano 2026", "trap italia", "drill italiana", "rap napoletano",
  "old school hip hop italiano", "underground rap italiano", "rap romano", "rap milano",
];
const PLAYLISTS_PER_QUERY = 15;
const MIN_PLAYLISTS = 2;

async function playlistTracksArtists(playlistId) {
  const key = String(playlistId);
  if (key in cache.playlistTracks) return cache.playlistTracks[key];
  const found = new Map();
  let next = `${API}/playlist/${playlistId}/tracks?limit=100`;
  for (let page = 0; next && page < 5; page++) {
    const data = await dz(next);
    if (!data) break;
    for (const t of data.data ?? []) if (t.artist?.id) found.set(t.artist.id, t.artist.name);
    next = data.next ?? null;
  }
  cache.playlistTracks[key] = [...found].map(([id, name]) => ({ id, name }));
  return cache.playlistTracks[key];
}

const playlistInfo = new Map(); // id artista -> { id, name, playlists: n }
if (!NO_EXPAND && !NO_PLAYLISTS) {
  const usedPlaylists = new Set();
  for (const q of PLAYLIST_QUERIES) {
    if (!(q in cache.playlistSearch)) {
      const data = await dz("/search/playlist", { q, limit: 25 });
      cache.playlistSearch[q] = (data?.data ?? [])
        .filter((p) => p.nb_tracks >= 15 && p.nb_tracks <= 500)
        .slice(0, PLAYLISTS_PER_QUERY)
        .map((p) => ({ id: p.id, title: p.title }));
    }
    for (const pl of cache.playlistSearch[q]) {
      if (usedPlaylists.has(pl.id)) continue; // una playlist conta una volta sola
      usedPlaylists.add(pl.id);
      for (const a of await playlistTracksArtists(pl.id)) {
        const e = playlistInfo.get(a.id) ?? { id: a.id, name: a.name, playlists: 0 };
        e.playlists++;
        playlistInfo.set(a.id, e);
      }
    }
    await saveCache();
  }
  console.log(`Playlist esaminate: ${usedPlaylists.size}, artisti distinti trovati: ${playlistInfo.size}`);
}

// prove di appartenenza al mercato italiano
const hasItalianEvidence = (links, playlists) =>
  links >= 3 || playlists >= MIN_PLAYLISTS || (links >= 2 && playlists >= 1);

// --------------------------------------------------------------- giro 0: artisti noti
{
  const seeds = [...artists.values()];
  for (const [i, seed] of seeds.entries()) {
    if (i % 25 === 0) console.log(`[noti ${i + 1}/${seeds.length}] ${seed.name}  —  album 2026 finora: ${albums.size}`);
    await processArtist(seed);
  }
  console.log(`Artisti noti letti: ${seeds.length}, album 2026 trovati: ${albums.size}`);
}

// --------------------------------------------------------------- giri di espansione
async function relatedOf(id) {
  if (!(id in cache.related)) {
    const data = await dz(`/artist/${id}/related`, { limit: 50 });
    cache.related[id] = (data?.data ?? []).map((a) => ({ id: a.id, name: a.name }));
  }
  return cache.related[id];
}

const weak = new Map(); // candidati senza prove sufficienti (per il rapporto finale)

if (!NO_EXPAND) {
  for (let round = 1; round <= ROUNDS; round++) {
    // prove da "correlati": quanti artisti noti indicano ciascun candidato
    const pool = new Map();
    const known = [...accepted.values()].filter((a) => expanding.has(a.id));
    for (const [i, seed] of known.entries()) {
      for (const r of await relatedOf(seed.id)) {
        if (examined.has(r.id)) continue;
        const c = pool.get(r.id) ?? { id: r.id, name: r.name, links: 0, from: [], playlists: 0 };
        c.links++;
        if (c.from.length < 5) c.from.push(seed.name);
        pool.set(r.id, c);
      }
      if ((i + 1) % 50 === 0) {
        console.log(`  giro ${round}: correlati letti per ${i + 1}/${known.length} artisti`);
        await saveCache();
      }
    }
    await saveCache();

    // prove da playlist
    for (const pl of playlistInfo.values()) {
      if (examined.has(pl.id)) continue;
      const c = pool.get(pl.id) ?? { id: pl.id, name: pl.name, links: 0, from: [], playlists: 0 };
      c.playlists = pl.playlists;
      pool.set(pl.id, c);
    }

    const pre = [...pool.values()].filter((c) => c.links >= MIN_LINKS || c.playlists >= MIN_PLAYLISTS);
    const eligible = pre
      .filter((c) => hasItalianEvidence(c.links, c.playlists))
      .sort((a, b) => b.links + 2 * b.playlists - (a.links + 2 * a.playlists));
    for (const c of pre) if (!hasItalianEvidence(c.links, c.playlists)) weak.set(c.id, c);
    console.log(
      `Giro ${round}: ${pool.size} candidati, ${pre.length} con qualche prova, ${eligible.length} con prove sufficienti ` +
        `(${pre.length - eligible.length} scartati: poche prove di essere italiani)`,
    );
    if (!eligible.length) break;

    let newAccepted = 0;
    for (const [i, cand] of eligible.entries()) {
      if (i % 25 === 0) console.log(`  [giro ${round}: ${i + 1}/${eligible.length}] ${cand.name}  —  album 2026 finora: ${albums.size}`);
      examined.add(cand.id);
      weak.delete(cand.id);
      const artist = { id: cand.id, name: cand.name, via: "related" };
      if (await processArtist(artist, cand, round)) {
        accepted.set(cand.id, artist);
        // fa da base per il giro dopo solo se italiano "sicuro": paese IT oppure 2+ playlist
        if (artist.confirmedIt || cand.playlists >= MIN_PLAYLISTS) expanding.add(cand.id);
        newAccepted++;
      }
    }
    console.log(`Giro ${round}: ${newAccepted} artisti nuovi accettati (album 2026 totali: ${albums.size})`);
    if (!newAccepted) break;
  }
  // candidati rimasti senza prove sufficienti: nel rapporto, da controllare a occhio
  for (const c of weak.values()) {
    if (examined.has(c.id)) continue;
    report.push({
      name: c.name, id: c.id, round: 0, links: c.links, playlists: c.playlists, linkedFrom: c.from,
      albums2026: [], accepted: false, reason: `poche prove di essere italiano (collegamenti ${c.links}, playlist ${c.playlists})`,
    });
  }
}

// --------------------------------------------------------------- date incomplete del catalogo
// Gli album trovati solo su Discogs hanno spesso soltanto l'anno ("2026"). Se esistono anche
// su Deezer (stesso artista e titolo) ne prendo la data completa: entrano come fonte Deezer e
// clean-albums.js sceglie la data piu' precisa.
{
  const incomplete = (await readJson("src/data/albums.json", [])).filter((a) => (a.date ?? "").length < 10);
  let completed = 0;
  for (const a of incomplete) {
    const artistName = cleanName(primaryArtistName(String(a.artist ?? "")));
    const title = String(a.title ?? "");
    const key = fold(`${artistName} ${title}`);
    if (!(key in cache.dateLookup)) {
      const data = await dz("/search/album", {
        q: `artist:"${artistName.replace(/"/g, "")}" album:"${title.replace(/"/g, "")}"`,
        limit: 5,
      });
      const m = (data?.data ?? []).find(
        (r) => fold(r.artist?.name ?? "") === fold(artistName) && baseTitle(r.title) === baseTitle(title),
      );
      let hit = null;
      if (m) {
        const d = await dz(`/album/${m.id}`);
        if (d?.release_date) {
          hit = {
            id: m.id,
            title: m.title,
            date: d.release_date,
            kind: (d.record_type ?? m.record_type ?? "").toLowerCase(),
            cover: d.cover_xl || d.cover_big || m.cover_xl || null,
            link: d.link ?? m.link ?? null,
            artist: m.artist?.name ?? artistName,
          };
        }
      }
      cache.dateLookup[key] = hit;
    }
    const hit = cache.dateLookup[key];
    if (hit && hit.date.length === 10 && hit.date.startsWith(YEAR) && KEEP_TYPES.has(hit.kind)) {
      if (!albums.has(hit.id)) completed++;
      albums.set(hit.id, {
        id: `dz-${hit.id}`,
        title: hit.title,
        kind: hit.kind === "ep" ? "ep" : "album",
        artist: hit.artist,
        date: hit.date,
        cover: hit.cover,
        source: "deezer",
        dzUrl: hit.link ?? `https://www.deezer.com/album/${hit.id}`,
      });
    }
  }
  await saveCache();
  console.log(`Date incomplete nel catalogo: ${incomplete.length}; completate da Deezer: ${completed}`);
}

await mkdir("src/data", { recursive: true });
await mkdir("data", { recursive: true });
await writeFile("src/data/albums-deezer-discovered.json", JSON.stringify([...albums.values()], null, 2));
await writeFile("data/older-dz-discovered.json", JSON.stringify(older, null, 2));
report.sort((a, b) => b.links - a.links);
await writeFile("data/deezer-candidates.json", JSON.stringify(report, null, 2));
await saveCache();

const acceptedCand = report.filter((r) => r.accepted);
console.log(`\nAlbum/EP del ${YEAR} su Deezer: ${albums.size} (da ${accepted.size} artisti)`);
console.log(`Uscite precedenti registrate (per le ristampe): ${older.length}`);
if (!NO_EXPAND) {
  const vetoed = report.filter((r) => String(r.reason).startsWith("MusicBrainz: paese"));
  console.log(`Artisti nuovi accettati con album 2026: ${acceptedCand.length}`);
  console.log(`Scartati perche' di un altro paese (MusicBrainz): ${vetoed.length}` +
    (vetoed.length ? ` (es. ${vetoed.slice(0, 8).map((r) => `${r.name} ${r.country}`).join(", ")})` : ""));
  for (const r of acceptedCand.slice(0, 15)) {
    console.log(`  + ${r.name}  (giro ${r.round}, collegamenti: ${r.links}, playlist: ${r.playlists})`);
  }
  console.log("  Elenco completo, anche scartati: data/deezer-candidates.json");
}
console.log("Salvati src/data/albums-deezer-discovered.json e data/older-dz-discovered.json.");
console.log("Ora lancia:  node scripts/clean-albums.js");