// Legge src/data/albums.json (generato da scripts/clean-albums.js) e prepara
// i campi che servono all'interfaccia.
import raw from "../data/albums.json";

const DAY = 24 * 60 * 60 * 1000;
const NEW_WINDOW_DAYS = 14;

const MONTHS = [
  "Gennaio", "Febbraio", "Marzo", "Aprile", "Maggio", "Giugno",
  "Luglio", "Agosto", "Settembre", "Ottobre", "Novembre", "Dicembre",
];
const MONTHS_SHORT = [
  "GEN", "FEB", "MAR", "APR", "MAG", "GIU",
  "LUG", "AGO", "SET", "OTT", "NOV", "DIC",
];

export const KIND_OPTIONS = [
  { value: "album", label: "Album" },
  { value: "ep", label: "EP" },
  { value: "mixtape", label: "Mixtape" },
];

const fold = (s) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

function getEditionLabel(title) {
  return /deluxe/i.test(String(title ?? "")) ? "Deluxe" : null;
}

export function enrichAlbum(album) {
  const [year, mm, dd] = (album.date ?? "").split("-");
  const monthIndex = mm ? Number(mm) - 1 : null;
  const hasMonth = monthIndex !== null && monthIndex >= 0 && monthIndex < 12;
  const hasDay = hasMonth && Boolean(dd);

  const shortDate = hasDay
    ? `${dd} ${MONTHS_SHORT[monthIndex]}`
    : hasMonth
      ? MONTHS_SHORT[monthIndex]
      : year;
  const fullDate = hasDay
    ? `${dd} ${MONTHS_SHORT[monthIndex]} ${year}`
    : hasMonth
      ? `${MONTHS_SHORT[monthIndex]} ${year}`
      : year;

  const age = hasDay ? Date.now() - Date.parse(album.date) : null;
  const editionLabel = getEditionLabel(album.title);
  const creditedArtists = Array.isArray(album.artistCredits)
    ? album.artistCredits
        .map((credit) => (typeof credit === "string" ? credit : credit?.name))
        .filter(Boolean)
    : [];

  return {
    ...album,
    key: album.key ?? album.id,
    covers: album.covers ?? (album.cover ? [album.cover] : []),
    monthKey: hasMonth ? `${year}-${String(monthIndex + 1).padStart(2, "0")}` : "none",
    shortDate,
    fullDate,
    dateIsPartial: !hasDay,
    isNew: age !== null && age >= 0 && age <= NEW_WINDOW_DAYS * DAY,
    editionLabel,
    searchText: fold([album.title, album.artist, album.genre, ...creditedArtists, editionLabel].filter(Boolean).join(" ")),
  };
}

export const ALBUMS = raw.map(enrichAlbum);

// Menu dei mesi: generato dal catalogo visibile, dal piu' recente.
export function getMonthOptions(albums = ALBUMS) {
  const keys = [...new Set(albums.map((a) => a.monthKey))]
    .filter((k) => k !== "none")
    .sort()
    .reverse();
  const options = keys.map((key) => {
    const [year, mm] = key.split("-");
    return { value: key, label: `${MONTHS[Number(mm) - 1]} ${year}` };
  });
  if (albums.some((a) => a.monthKey === "none")) {
    options.push({ value: "none", label: "Data incompleta" });
  }
  return options;
}

export const MONTH_OPTIONS = getMonthOptions(ALBUMS);

export function matchesQuery(album, query) {
  const terms = fold(query).split(" ").filter(Boolean);
  return terms.length === 0 || terms.every((term) => album.searchText.includes(term));
}
