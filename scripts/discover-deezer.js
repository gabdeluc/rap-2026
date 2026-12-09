// Scoperta Deezer senza liste di artisti precompilate.
// Uso: aggiorna prima il pool con node scripts/sync-spotify.js --rescan-genres,
// poi node scripts/discover-deezer.js [--refresh] [--min-playlists 2].
// La discovery parte da playlist pubbliche trovate con query italiane; considera
// candidati gli artisti principali delle tracce ricorrenti in playlist distinte.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import process from "node:process";
import { fold } from "./lib/normalize.js";

const YEAR = process.env.RELEASE_YEAR ?? "2026";
const API = "https://api.deezer.com";
const RAP_GENRE_ID = 116;
const KEEP_TYPES = new Set(["album", "ep"]);
const CACHE_FILE = "data/deezer-cache.local.json";
const OUTPUT_FILE = "src/data/albums-deezer-discovered.json";
const REPORT_FILE = "data/deezer-candidates.json";
const OLDER_FILE = "data/older-dz-discovered.json";
const PLAYLIST_CACHE_TTL = 7 * 24 * 60 * 60 * 1000;
const ARTIST_ALBUM_CACHE_TTL = 24 * 60 * 60 * 1000;
const SPOTIFY_POOL_TTL = 7 * 24 * 60 * 60 * 1000;
const ITALIAN_GENRES = new Set([
  "italian hip hop",
  "trap italiana",
  "italian underground hip hop",
  "rap napoletano",
  "drill italiana",
  "rap italiano old school",
]);

const args = process.argv.slice(2);
const REFRESH = args.includes("--refresh");
const minPlaylistsIndex = args.indexOf("--min-playlists");
const MIN_PLAYLISTS = minPlaylistsIndex >= 0
  ? Math.max(1, Number(args[minPlaylistsIndex + 1]) || 2)
  : 2;

const PLAYLIST_QUERIES = [
  "rap italiano",
  "rap italiano 2026",
  "nuove uscite rap italiano",
  "hip hop italiano",
  "trap italiana",
  "drill italiana",
  "rap underground italiano",
  "rap napoletano",
  "rap romano",
  "rap milanese",
];
const PLAYLISTS_PER_QUERY = 15;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJson(path, value) {
  await mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + "\n");
}

async function deezer(pathOrUrl, params = {}) {
  const url = pathOrUrl.startsWith("http") ? new URL(pathOrUrl) : new URL(API + pathOrUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);

  for (let attempt = 1; attempt <= 4; attempt++) {
    await sleep(250);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      if (response.status === 429 || response.status >= 500) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (data?.error) {
        if (data.error.code === 4) {
          console.log("  Quota Deezer raggiunta; attendo 6 secondi.");
          await sleep(6000);
          continue;
        }
        return null;
      }
      return data;
    } catch (error) {
      console.log(`  Rete Deezer (${error.message}), tentativo ${attempt}/4.`);
      if (attempt < 4) await sleep(1500 * attempt);
    }
  }
  return null;
}

const cache = await readJson(CACHE_FILE, {});
cache.version = 2;
cache.playlistSearch ??= {};
cache.playlistTracks ??= {};
cache.artistAlbums ??= {};
cache.albumDetails ??= {};

const spotifyDb = await readJson("data/spotify-db.json", null);
const poolAge = spotifyDb?.poolDoneAt ? Date.now() - Date.parse(spotifyDb.poolDoneAt) : Infinity;
if (
  !spotifyDb
  || !Array.isArray(spotifyDb.validGenres)
  || !spotifyDb.validGenres.length
  || !Number.isFinite(poolAge)
  || poolAge > SPOTIFY_POOL_TTL
) {
  throw new Error("Pool Spotify assente o non aggiornato: esegui prima node scripts/sync-spotify.js --rescan-genres.");
}

const spotifyArtistByName = new Map(
  Object.values(spotifyDb.artists ?? {})
    .filter((artist) => artist.via === "feature" || (artist.genres ?? []).some((genre) => ITALIAN_GENRES.has(genre)))
    .map((artist) => [fold(artist.name), artist.name]),
);
const artistOverrides = await readJson("data/artist-overrides.json", {});

async function findPlaylists(query) {
  const data = await deezer("/search/playlist", { q: query, limit: 25 });
  return (data?.data ?? [])
    .filter((playlist) => playlist.public !== false && playlist.nb_tracks >= 10 && playlist.nb_tracks <= 500)
    .slice(0, PLAYLISTS_PER_QUERY)
    .map((playlist) => ({
      id: String(playlist.id),
      title: playlist.title,
      checksum: playlist.checksum ?? null,
      modDate: playlist.mod_date ?? null,
      link: playlist.link ?? `https://www.deezer.com/playlist/${playlist.id}`,
    }));
}

async function getPlaylistArtists(playlist) {
  const old = cache.playlistTracks[playlist.id];
  const cachedAge = old?.cachedAt ? Date.now() - Date.parse(old.cachedAt) : Infinity;
  const unchanged = old
    && old.checksum === playlist.checksum
    && old.modDate === playlist.modDate
    && cachedAge < PLAYLIST_CACHE_TTL;
  if (!REFRESH && unchanged) return old.artists;

  const artists = new Map();
  let complete = true;
  let next = `${API}/playlist/${playlist.id}/tracks?limit=100`;
  for (let page = 0; next && page < 5; page++) {
    const data = await deezer(next);
    if (!data) {
      complete = false;
      break;
    }
    for (const track of data.data ?? []) {
      // Solo l'artista principale conta come segnale di scena; i featuring esteri
      // non devono diventare candidati solo perché compaiono nei crediti.
      const artist = track.artist;
      if (artist?.id && artist?.name) artists.set(String(artist.id), artist.name);
    }
    next = data.next ?? null;
  }

  const result = [...artists].map(([id, name]) => ({ id, name }));
  if (next) complete = false;
  if (complete) {
    cache.playlistTracks[playlist.id] = {
      checksum: playlist.checksum,
      modDate: playlist.modDate,
      cachedAt: new Date().toISOString(),
      artists: result,
    };
  }
  return result;
}

async function getArtistAlbums(artistId) {
  const key = String(artistId);
  const old = cache.artistAlbums[key];
  const cachedAge = old?.cachedAt ? Date.now() - Date.parse(old.cachedAt) : Infinity;
  if (!REFRESH && old?.albums && cachedAge < ARTIST_ALBUM_CACHE_TTL) return old.albums;

  const all = [];
  let complete = true;
  let next = `${API}/artist/${artistId}/albums?limit=100`;
  for (let page = 0; next && page < 20; page++) {
    const data = await deezer(next);
    if (!data) {
      complete = false;
      break;
    }
    all.push(...(data.data ?? []));
    next = data.next ?? null;
  }
  if (next) complete = false;
  if (complete) {
    cache.artistAlbums[key] = { cachedAt: new Date().toISOString(), albums: all };
  }
  return all;
}

async function albumDetails(albumId) {
  const key = String(albumId);
  if (!REFRESH && cache.albumDetails[key]) return cache.albumDetails[key];
  const details = await deezer(`/album/${key}`);
  if (details) cache.albumDetails[key] = details;
  return details;
}

async function isRapAlbum(album) {
  if (album.genre_id != null && Number(album.genre_id) !== -1) {
    return Number(album.genre_id) === RAP_GENRE_ID;
  }
  const details = await albumDetails(album.id);
  if (details?.genre_id != null && Number(details.genre_id) !== -1) {
    return Number(details.genre_id) === RAP_GENRE_ID;
  }
  return (details?.genres?.data ?? []).some((genre) => Number(genre.id) === RAP_GENRE_ID);
}

const playlistMap = new Map();
for (const query of PLAYLIST_QUERIES) {
  const playlists = await findPlaylists(query);
  cache.playlistSearch[query] = playlists;
  console.log(`Playlist «${query}»: ${playlists.length}`);
  for (const playlist of playlists) {
    let entry = playlistMap.get(playlist.id);
    if (!entry) {
      entry = { ...playlist, queries: new Set() };
      playlistMap.set(playlist.id, entry);
    }
    entry.queries.add(query);
  }
}

const artistSignals = new Map();
let playlistsRead = 0;
for (const playlist of playlistMap.values()) {
  const artists = await getPlaylistArtists(playlist);
  for (const artist of artists) {
    let signal = artistSignals.get(artist.id);
    if (!signal) {
      signal = { id: artist.id, name: artist.name, playlists: new Map() };
      artistSignals.set(artist.id, signal);
    }
    signal.playlists.set(playlist.id, {
      id: playlist.id,
      title: playlist.title,
      link: playlist.link,
      queries: [...playlist.queries],
    });
  }
  playlistsRead++;
  if (playlistsRead % 20 === 0) {
    console.log(`Playlist analizzate: ${playlistsRead}/${playlistMap.size}`);
    await writeJson(CACHE_FILE, cache);
  }
}

const candidates = [...artistSignals.values()]
  .map((artist) => ({ ...artist, playlists: [...artist.playlists.values()] }))
  .sort((a, b) => b.playlists.length - a.playlists.length || a.name.localeCompare(b.name));
const playlistCandidates = candidates.filter((artist) => artist.playlists.length >= MIN_PLAYLISTS);
console.log(`Artisti candidati: ${candidates.length}; con almeno ${MIN_PLAYLISTS} playlist: ${playlistCandidates.length}`);
console.log(`Artisti confermati dal pool Spotify dei generi italiani: ${spotifyArtistByName.size}`);

const albums = new Map();
const older = new Map();
const report = [];
for (const [index, candidate] of playlistCandidates.entries()) {
  const override = artistOverrides[candidate.id];
  const spotifyMatch = spotifyArtistByName.get(fold(candidate.name)) ?? null;
  const overrideHasReason = typeof override?.reason === "string" && override.reason.trim().length > 0;
  const overrideNeedsReason = ["include", "exclude"].includes(override?.decision) && !overrideHasReason;
  const manuallyIncluded = override?.decision === "include" && overrideHasReason;
  const manuallyExcluded = override?.decision === "exclude" && overrideHasReason;
  const verifiedBySpotify = Boolean(spotifyMatch);

  if (manuallyExcluded || overrideNeedsReason || (!manuallyIncluded && !verifiedBySpotify)) {
    report.push({
      id: candidate.id,
      name: candidate.name,
      playlistCount: candidate.playlists.length,
      playlists: candidate.playlists,
      decision: manuallyExcluded ? "exclude" : "review",
      verification: manuallyExcluded ? "manual-override" : overrideNeedsReason ? "invalid-override" : "no-spotify-genre-match",
      spotifyMatch,
      overrideReason: overrideHasReason ? override.reason : null,
      accepted: false,
      releases2026: [],
      reason: manuallyExcluded
        ? "escluso da data/artist-overrides.json"
        : overrideNeedsReason
          ? "override non applicato: aggiungi una motivazione in data/artist-overrides.json"
        : "nessuna conferma nel pool Spotify dei generi rap italiani",
    });
    continue;
  }

  if (index % 25 === 0) console.log(`[${index + 1}/${playlistCandidates.length}] ${candidate.name} — release in catalogo: ${albums.size}`);
  const artistAlbums = await getArtistAlbums(candidate.id);
  const candidateReleases = [];
  for (let album of artistAlbums) {
    if (!KEEP_TYPES.has(String(album.record_type ?? "").toLowerCase())) continue;
    if (!album.release_date || album.genre_id == null || Number(album.genre_id) === -1) {
      const details = await albumDetails(album.id);
      if (!details) continue;
      album = { ...album, ...details };
    }

    const date = String(album.release_date ?? "");
    const year = date.slice(0, 4);
    if (year && year < YEAR) {
      older.set(`${candidate.name}|${album.title}`, { artist: candidate.name, title: album.title });
      continue;
    }
    if (year !== YEAR || !(await isRapAlbum(album))) continue;

    const kind = String(album.record_type).toLowerCase();
    const record = {
      id: `dz-${album.id}`,
      title: album.title,
      kind: kind === "ep" ? "ep" : "album",
      artist: candidate.name,
      date,
      cover: album.cover_xl || album.cover_big || album.cover || null,
      source: "deezer",
      dzUrl: album.link ?? `https://www.deezer.com/album/${album.id}`,
    };
    albums.set(String(album.id), record);
    candidateReleases.push({ id: record.id, title: record.title, date: record.date });
  }
  report.push({
    id: candidate.id,
    name: candidate.name,
    playlistCount: candidate.playlists.length,
    playlists: candidate.playlists,
    decision: "include",
    verification: manuallyIncluded ? "manual-override" : "spotify-italian-genre",
    spotifyMatch,
    overrideReason: overrideHasReason ? override.reason : null,
    accepted: candidateReleases.length > 0,
    releases2026: candidateReleases,
    reason: candidateReleases.length ? "album/EP 2026 classificato Rap/Hip Hop da Deezer" : "nessun album/EP 2026 Rap/Hip Hop trovato",
  });
  if ((index + 1) % 25 === 0) await writeJson(CACHE_FILE, cache);
}

await writeJson(OUTPUT_FILE, [...albums.values()]);
await writeJson(OLDER_FILE, [...older.values()]);
await writeJson(REPORT_FILE, report);
await writeJson(CACHE_FILE, cache);
console.log(`\nAlbum/EP rap del ${YEAR} trovati su Deezer: ${albums.size}.`);
console.log(`Segnali antecedenti al ${YEAR} salvati per i controlli ristampe: ${older.size}.`);
console.log(`Salvati ${OUTPUT_FILE}, ${OLDER_FILE} e ${REPORT_FILE}.`);
