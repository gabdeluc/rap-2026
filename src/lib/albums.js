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
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

function enrich(album) {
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

  return {
    ...album,
    key: album.key ?? album.id,
    covers: album.covers ?? (album.cover ? [album.cover] : []),
    monthKey: hasMonth ? `${year}-${String(monthIndex + 1).padStart(2, "0")}` : "none",
    shortDate,
    fullDate,
    dateIsPartial: !hasDay,
    isNew: age !== null && age >= 0 && age <= NEW_WINDOW_DAYS * DAY,
    searchText: fold(`${album.title} ${album.artist}`),
  };
}

export const ALBUMS = raw.map(enrich);

// Menu dei mesi: generato dai dati, dal piu' recente
export const MONTH_OPTIONS = (() => {
  const keys = [...new Set(ALBUMS.map((a) => a.monthKey))]
    .filter((k) => k !== "none")
    .sort()
    .reverse();
  const options = keys.map((key) => {
    const [year, mm] = key.split("-");
    return { value: key, label: `${MONTHS[Number(mm) - 1]} ${year}` };
  });
  if (ALBUMS.some((a) => a.monthKey === "none")) {
    options.push({ value: "none", label: "Data incompleta" });
  }
  return options;
})();

export function matchesQuery(album, query) {
  const q = fold(query.trim());
  return !q || album.searchText.includes(q);
}