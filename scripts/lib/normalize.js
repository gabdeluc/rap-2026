// scripts/lib/normalize.js
// Funzioni condivise per confrontare titoli e artisti tra le varie fonti.

// Parole che indicano una riedizione dello stesso album
const EDITION_WORDS = [
  "deluxe", "expanded", "extended", "special edition", "edizione speciale",
  "anniversary", "reloaded", "complete edition", "platinum edition",
  "tour edition", "bonus", "edition", "edizione", "version", "versione",
  "reissue", "remastered",
];
const editionRegex = new RegExp(`\\b(${EDITION_WORDS.join("|")})\\b`, "i");

export function isEditionTitle(title) {
  return editionRegex.test(String(title ?? "")) || /deluxe/i.test(String(title ?? ""));
}

export function stripAccents(s) {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

// minuscolo, senza accenti ne' punteggiatura
export function fold(s) {
  return stripAccents(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

// Titolo "base": senza (Deluxe), [Explicit], "- EP", " EP" finale ecc.
export function baseTitle(title) {
  let t = title;
  // parentesi con parola di edizione, oppure esattamente (Explicit)/(Clean)/(EP)
  t = t.replace(/[([][^)\]]*[)\]]/g, (m) =>
    editionRegex.test(m) || /^[([]\s*(explicit|clean|ep)\s*[)\]]$/i.test(m) ? "" : m,
  );
  // suffisso dopo trattino o due punti: "- Deluxe Edition", "- EP"
  t = t.replace(/\s[-–—:]\s*[^-–—:]*$/g, (m) =>
    editionRegex.test(m) || /^\s[-–—:]\s*(ep|explicit|clean)\s*$/i.test(m) ? "" : m,
  );
  // Alcune fonti concatenano Deluxe al suffisso o lo scrivono come GDELUXE.
  t = t.replace(/\s+(?:g\s*)?deluxe(?:\s+version)?\s*$/i, "");
  t = t.replace(/\s+EP$/i, "");
  const normalized = fold(t);
  // Il più finale è parte del titolo (es. VISION+), non semplice punteggiatura.
  return /\+\s*$/.test(t) ? `${normalized} plus`.trim() : normalized;
}

// Primo artista del credito: "A feat. B", "A & B", "A, B", "A x B" -> "A"
const ARTIST_SPLIT =
  /\s+(?:feat\.?|ft\.?|featuring|con|with|x|e|and|&|\+|vs\.?)\s+|\s*[,;/]\s*/i;

export function primaryArtistName(name) {
  return name.split(ARTIST_SPLIT)[0].trim();
}

// Tutti gli artisti accreditati, normalizzati e senza ripetizioni.
// Serve a confrontare collaborazioni tra fonti che riportano crediti incompleti.
export function artistCreditNames(name) {
  return [...new Set(
    String(name ?? "")
    .split(ARTIST_SPLIT)
      .map((artist) => fold(artist.replace(/\s*\(\d+\)\s*$/, "")))
      .filter(Boolean),
  )];
}

export function primaryArtist(name) {
  return fold(primaryArtistName(name));
}

// Chiave per riconoscere lo stesso album tra fonti ed edizioni
export function groupKey(album) {
  return `${primaryArtist(album.artist)}|${baseTitle(album.title)}`;
}

// Distanza di Levenshtein, per cercare titoli molto simili
export function levenshtein(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return dp[a.length][b.length];
}
