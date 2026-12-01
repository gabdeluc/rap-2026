// scripts/clean-albums.js
// Uso: node scripts/clean-albums.js
// Unisce le fonti, elimina i doppioni (stesso album in edizioni o fonti diverse)
// e scrive src/data/albums.json.
// Regola: deluxe e standard sono la stessa uscita; si tiene la deluxe con la data
// di uscita originale (la piu' vecchia tra quelle complete).

import { readFile, writeFile } from "node:fs/promises";
import {
  baseTitle,
  groupKey,
  isEditionTitle,
  levenshtein,
  primaryArtist,
} from "./lib/normalize.js";

// Fonti da unire (se un file non esiste viene saltato)
const INPUTS = [
  "src/data/albums-raw.json", // MusicBrainz
  "src/data/albums-deezer.json",
  "src/data/albums-deezer-discovered.json", // discovery Deezer separata
  "src/data/albums-discogs.json",
  "src/data/albums-spotify.json",
];
const OUTPUT = "src/data/albums.json";
const OVERRIDES_FILE = "data/album-overrides.json";

const raw = [];
for (const file of INPUTS) {
  try {
    const items = JSON.parse(await readFile(file, "utf8"));
    console.log(`Letti ${items.length} album da ${file}`);
    raw.push(...items);
  } catch {
    console.log(`(saltato: ${file} non trovato)`);
  }
}

// Uscite precedenti al 2026 degli stessi artisti (MusicBrainz, Deezer e Spotify):
// se un "album 2026" coincide con una di queste e' una ristampa, non una novita'
// Per ogni chiave ricordo anche QUALE fonte ha segnalato la versione precedente: serve a
// controllare le esclusioni a mano.
const OLDER_FILES = {
  "data/older-mb.json": "MusicBrainz",
  "data/older-dz.json": "Deezer",
  "data/older-dz-discovered.json": "Deezer discovery",
  "data/older-sp.json": "Spotify",
};
const olderKeys = new Map(); // chiave -> Set di fonti
for (const [file, label] of Object.entries(OLDER_FILES)) {
  try {
    for (const o of JSON.parse(await readFile(file, "utf8"))) {
      const k = groupKey(o);
      if (!olderKeys.has(k)) olderKeys.set(k, new Set());
      olderKeys.get(k).add(label);
    }
    console.log(`Letto ${file}`);
  } catch {
    console.log(`(saltato: ${file} non trovato)`);
  }
}

// Album che vuoi tenere anche se esiste una versione precedente al 2026:
// data/keep-keys.json = lista di chiavi, es. ["achille lauro|comuni mortali"]
let keepKeys = new Set();
try {
  keepKeys = new Set(JSON.parse(await readFile("data/keep-keys.json", "utf8")));
  console.log(`Letto data/keep-keys.json (${keepKeys.size} album da tenere)`);
} catch {
  // nessun file: nessuna eccezione
}
const excludedAsReissue = [];

// 1) via i doppioni esatti (stesso id)
const byId = new Map();
for (const a of raw) byId.set(a.id, a);

// 2) raggruppo per artista principale + titolo base
const groups = new Map();
for (const a of byId.values()) {
  const key = groupKey(a);
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(a);
}

const cleaned = [];
const merged = [];

for (const [key, items] of groups) {
  if (olderKeys.has(key) && !keepKeys.has(key)) {
    excludedAsReissue.push({
      key,
      artist: items[0].artist,
      title: items[0].title,
      date: items.map((i) => i.date).filter(Boolean).sort()[0] ?? null,
      sources: items.map((i) => i.source),
      olderSeenOn: [...olderKeys.get(key)],
    });
    continue;
  }

  // preferisco la versione deluxe; a parita', quella con titolo piu' lungo
  const sorted = [...items].sort((a, b) => {
    const da = isEditionTitle(a.title) ? 1 : 0;
    const db = isEditionTitle(b.title) ? 1 : 0;
    if (da !== db) return db - da;
    return b.title.length - a.title.length;
  });
  const chosen = sorted[0];

  // data: preferisco quelle complete (AAAA-MM-GG); tra queste la piu' vecchia
  const dates = items.map((i) => i.date).filter(Boolean);
  const full = dates.filter((d) => d.length === 10).sort();
  const date =
    full[0] ?? dates.sort((a, b) => b.length - a.length || a.localeCompare(b))[0];

  // copertine candidate, in ordine di affidabilita'
  const covers = [];
  for (const src of ["spotify", "deezer", "musicbrainz", "discogs"]) {
    for (const i of items) {
      if (i.source === src && i.cover && !covers.includes(i.cover)) covers.push(i.cover);
    }
  }

  const mbItem = items.find((i) => i.source === "musicbrainz");

  cleaned.push({
    ...chosen,
    key,
    date,
    cover: covers[0] ?? null,
    covers,
    sources: [...new Set(items.map((i) => i.source))],
    dzUrl: items.find((i) => i.dzUrl)?.dzUrl ?? null,
    dcUrl: items.find((i) => i.dcUrl)?.dcUrl ?? null,
    spUrl: items.find((i) => i.spUrl)?.spUrl ?? null,
    mbUrl: mbItem ? `https://musicbrainz.org/release-group/${mbItem.id}` : null,
    editionsMerged: items.length,
  });

  if (items.length > 1) {
    merged.push(items.map((i) => `${i.title} [${i.source}]`).join("  +  "));
  }
}

// Correzioni di metadati generate o verificate separatamente. Gli override
// sono applicati dopo la fusione, quindi sopravvivono alla rigenerazione.
let overrides = [];
try {
  overrides = JSON.parse(await readFile(OVERRIDES_FILE, "utf8"));
} catch {
  // File facoltativo.
}

const overridesByKey = new Map(overrides.map((item) => [item.key, item]));
let appliedOverrides = 0;
for (const album of cleaned) {
  const override = overridesByKey.get(album.key);
  if (!override?.date) continue;
  if (!/^\d{4}(?:-\d{2})?(?:-\d{2})?$/.test(override.date)) {
    console.warn(`Data override non valida per ${album.key}: ${override.date}`);
    continue;
  }

  album.date = override.date;
  if (override.dateSource) album.dateSource = override.dateSource;
  if (override.dateSourceUrl) album.dateSourceUrl = override.dateSourceUrl;
  appliedOverrides++;
}
if (appliedOverrides) console.log(`Correzioni data applicate: ${appliedOverrides}`);

// piu' recenti per primi
cleaned.sort((a, b) => b.date.localeCompare(a.date));
await writeFile(OUTPUT, JSON.stringify(cleaned, null, 2));

// --- controlli utili per accorgersi di errori ---

// possibili doppioni rimasti: stesso artista, titoli quasi uguali
const byArtist = new Map();
for (const a of cleaned) {
  const k = primaryArtist(a.artist);
  if (!byArtist.has(k)) byArtist.set(k, []);
  byArtist.get(k).push(a);
}
const similarPairs = [];
for (const list of byArtist.values()) {
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = baseTitle(list[i].title);
      const b = baseTitle(list[j].title);
      const longest = Math.max(a.length, b.length);
      const contained = Math.min(a.length, b.length) >= 5 && (a.includes(b) || b.includes(a));
      if (contained || (longest > 0 && 1 - levenshtein(a, b) / longest >= 0.8)) {
        similarPairs.push(`${list[i].artist}: "${list[i].title}"  ~  "${list[j].title}"`);
      }
    }
  }
}

// titolo uguale al nome dell'artista (puo' essere un album omonimo o un errore)
const selfTitled = cleaned.filter((a) => baseTitle(a.title) === primaryArtist(a.artist));

console.log(`\nVoci in ingresso: ${raw.length}`);
console.log(`Voci dopo la pulizia: ${cleaned.length}`);
console.log(`Gruppi unificati: ${merged.length}`);
if (excludedAsReissue.length) {
  console.log(`\nEsclusi perche' esiste una versione precedente al 2026 (${excludedAsReissue.length}):`);
  for (const e of excludedAsReissue.slice(0, 40)) {
    console.log(`  - ${e.artist} — ${e.title}   [versione precedente segnalata da: ${e.olderSeenOn.join(", ")}]`);
  }
  if (excludedAsReissue.length > 40) console.log(`  ... e altri ${excludedAsReissue.length - 40}`);
  await writeFile("data/excluded-as-reissue.json", JSON.stringify(excludedAsReissue, null, 2) + "\n");
  console.log("  Elenco completo con le chiavi: data/excluded-as-reissue.json");
  console.log("  Se una esclusione e' sbagliata, copia la sua \"key\" in data/keep-keys.json");
}

if (similarPairs.length) {
  console.log(`\nPossibili doppioni rimasti (${similarPairs.length}), da controllare:`);
  for (const p of similarPairs.slice(0, 40)) console.log("  - " + p);
  if (similarPairs.length > 40) console.log(`  ... e altri ${similarPairs.length - 40}`);
}
if (selfTitled.length) {
  console.log(`\nTitolo uguale al nome dell'artista (${selfTitled.length}), puo' essere un errore:`);
  for (const a of selfTitled.slice(0, 40)) console.log(`  - ${a.artist} — ${a.title} [${a.sources.join(", ")}]`);
}
const partialDates = cleaned.filter((a) => a.date.length < 10).length;
if (partialDates) console.log(`\n${partialDates} album hanno solo anno o mese (data incompleta).`);
console.log(`\nSalvato in ${OUTPUT}`);
