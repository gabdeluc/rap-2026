import { useCallback, useEffect, useMemo, useState } from "react";
import { ALBUMS, KIND_OPTIONS, enrichAlbum, getMonthOptions, matchesQuery } from "./lib/albums";
import { loadManualAlbums, normalizeManualAlbum, saveManualAlbums } from "./lib/manualAlbums";
import AlbumCard from "./components/AlbumCard";
import AlbumRow from "./components/AlbumRow";
import AlbumModal from "./components/AlbumModal";
import ManualAlbumManager from "./components/ManualAlbumManager";

const APP_NAME = "BARRE ’26";
const HIDDEN_STORAGE_KEY = "rap2026:hidden";

// Album nascosti dall'utente: salvati nel browser, per chiave stabile (artista|titolo)
function loadHidden() {
  try {
    return new Set(JSON.parse(localStorage.getItem(HIDDEN_STORAGE_KEY) ?? "[]"));
  } catch {
    return new Set();
  }
}
const INITIAL_FILTERS = { month: "Tutti", kind: "Tutti", query: "" };

const selectClass =
  "px-gutter-md py-1.5 pr-8 rounded-full bg-light-surface-container-lowest border border-light-outline-variant text-light-on-surface font-label text-label-md focus:border-light-on-surface focus:ring-0";

const viewOn =
  "inline-flex items-center gap-1.5 px-3 py-1 rounded-sm bg-light-surface-container-lowest text-light-on-surface transition-colors duration-state-change";
const viewOff =
  "inline-flex items-center gap-1.5 px-3 py-1 rounded-sm text-light-on-surface-variant hover:text-light-on-surface transition-colors duration-state-change";

export default function App() {
  const [filters, setFilters] = useState(INITIAL_FILTERS);
  const [view, setView] = useState("grid");
  const [selected, setSelected] = useState(null);
  const [hiddenKeys, setHiddenKeys] = useState(loadHidden);
  const [showHidden, setShowHidden] = useState(false);
  const [manualAlbums, setManualAlbums] = useState(loadManualAlbums);
  const [storageAvailable, setStorageAvailable] = useState(() => {
    try {
      return Boolean(globalThis.localStorage);
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(HIDDEN_STORAGE_KEY, JSON.stringify([...hiddenKeys]));
    } catch {
      // storage non disponibile: i nascosti valgono solo per questa sessione
    }
  }, [hiddenKeys]);

  const commitManualAlbums = useCallback((next) => {
    setManualAlbums(next);
    setStorageAvailable(saveManualAlbums(next));
  }, []);

  const catalogAlbums = useMemo(() => {
    const sourceKeys = new Set(ALBUMS.map((album) => album.key));
    return [...ALBUMS, ...manualAlbums.map(enrichAlbum).filter((album) => !sourceKeys.has(album.key))];
  }, [manualAlbums]);
  const monthOptions = useMemo(() => getMonthOptions(catalogAlbums), [catalogAlbums]);

  const addManualAlbum = useCallback((draft) => {
    if (manualAlbums.length >= 500) {
      return { ok: false, error: "Il registro manuale può contenere al massimo 500 album." };
    }
    let album;
    try {
      album = normalizeManualAlbum(draft);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Dati non validi." };
    }
    const knownKeys = new Set([...ALBUMS.map((item) => item.key), ...manualAlbums.map((item) => item.key)]);
    if (knownKeys.has(album.key)) {
      return { ok: false, error: "Questo album sembra già presente nel catalogo o nel registro manuale." };
    }
    commitManualAlbums([...manualAlbums, album]);
    return { ok: true };
  }, [commitManualAlbums, manualAlbums]);

  const removeManualAlbum = useCallback((id) => {
    commitManualAlbums(manualAlbums.filter((album) => album.id !== id));
  }, [commitManualAlbums, manualAlbums]);

  const importManualAlbums = useCallback((imported) => {
    const knownKeys = new Set([...ALBUMS.map((item) => item.key), ...manualAlbums.map((item) => item.key)]);
    const added = [];
    for (const album of imported) {
      if (knownKeys.has(album.key)) continue;
      knownKeys.add(album.key);
      added.push(album);
    }
    if (added.length) commitManualAlbums([...manualAlbums, ...added]);
    return { ok: true, added: added.length };
  }, [commitManualAlbums, manualAlbums]);

  const toggleHidden = useCallback((key) => {
    setHiddenKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const hiddenCount = useMemo(
    () => catalogAlbums.filter((a) => hiddenKeys.has(a.key)).length,
    [catalogAlbums, hiddenKeys],
  );
  const catalogSize = catalogAlbums.length - hiddenCount;

  const setFilter = (key, value) => setFilters((f) => ({ ...f, [key]: value }));
  const closeModal = useCallback(() => setSelected(null), []);

  const items = useMemo(
    () =>
      catalogAlbums.filter(
        (a) =>
          (showHidden || !hiddenKeys.has(a.key)) &&
          (filters.month === "Tutti" || a.monthKey === filters.month) &&
          (filters.kind === "Tutti" || a.kind === filters.kind) &&
          matchesQuery(a, filters.query),
      ),
    [catalogAlbums, filters, hiddenKeys, showHidden],
  );

  const hiddenMatches = useMemo(
    () =>
      showHidden
        ? 0
        : catalogAlbums.filter(
            (a) =>
              hiddenKeys.has(a.key) &&
              (filters.month === "Tutti" || a.monthKey === filters.month) &&
              (filters.kind === "Tutti" || a.kind === filters.kind) &&
              matchesQuery(a, filters.query),
          ).length,
    [catalogAlbums, filters, hiddenKeys, showHidden],
  );

  return (
    <div className="min-h-screen flex flex-col">
      {/* Header */}
      <header className="sticky top-0 z-30 bg-light-surface border-b border-light-outline-variant">
        <div className="max-w-7xl mx-auto px-page-margin h-16 flex items-center justify-between gap-gutter-lg">
          <div className="flex items-center gap-gutter-xl">
            <a
              href="#top"
              className="flex items-center gap-gutter-sm shrink-0 rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-light-primary"
            >
              <span className="inline-flex items-center justify-center w-8 h-8 rounded-sm bg-light-primary text-light-on-primary font-mono text-mono-md font-semibold">
                B26
              </span>
              <span className="font-headline text-headline-md text-light-on-surface tracking-tight">
                {APP_NAME}
              </span>
            </a>
            <nav aria-label="Navigazione principale" className="hidden md:flex items-center gap-gutter-lg">
              <a
                href="#top"
                aria-current="page"
                className="font-label text-label-lg text-light-on-surface border-b-2 border-light-primary py-5 whitespace-nowrap"
              >
                Uscite 2026
              </a>
            </nav>
          </div>

          <div className="flex items-center gap-gutter-md flex-1 max-w-sm justify-end">
            <div role="search" className="relative flex items-center w-full">
              <span
                className="material-symbols-outlined text-light-outline absolute left-3 pointer-events-none text-lg"
                aria-hidden="true"
              >
                search
              </span>
              <input
                type="search"
                value={filters.query}
                onChange={(e) => setFilter("query", e.target.value)}
                aria-label="Cerca album o artista"
                placeholder="Cerca artista o disco..."
                className="w-full pl-9 pr-gutter-md py-1.5 rounded-full bg-light-surface-container-lowest border border-light-outline-variant text-light-on-surface placeholder:text-light-outline font-body text-body-md focus:border-light-on-surface focus:ring-0 transition-colors duration-state-change"
              />
            </div>
          </div>
        </div>
      </header>

      <main
        id="top"
        className="flex-1 max-w-7xl w-full mx-auto px-page-margin py-gutter-xl flex flex-col gap-gutter-lg"
      >
        {/* Titolo e conteggio */}
        <section className="flex flex-col md:flex-row md:items-end justify-between gap-gutter-md border-b border-light-outline-variant pb-gutter-lg">
          <div className="flex flex-col gap-gutter-xs">
            <div className="flex items-center gap-gutter-sm">
              <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-light-primary text-light-on-primary font-mono text-mono-sm">
                ARCHIVIO 2026
              </span>
              <span className="font-mono text-mono-sm text-light-on-surface-variant">
                SPOTIFY · DISCOGS · DEEZER · MUSICBRAINZ
              </span>
            </div>
            <h1 className="font-display text-display-lg-mobile md:text-display-lg text-light-on-surface text-balance">
              Uscite Rap &amp; Hip Hop
            </h1>
            <p className="font-body text-body-lg text-light-on-surface-variant max-w-prose text-pretty">
              Uscite rap, trap e hip hop del 2026, raccolte dalle fonti del catalogo e ordinate per data.
            </p>
          </div>
          <div className="flex flex-col items-start md:items-end shrink-0">
            <span className="font-headline text-headline-md text-light-on-surface tabular-nums">
              {items.length === 1 ? "1 disco" : `${items.length} dischi`}
            </span>
            {hiddenCount > 0 && (
              <button
                type="button"
                aria-pressed={showHidden}
                onClick={() => setShowHidden((v) => !v)}
                className="mb-1 font-label text-label-md text-light-primary underline underline-offset-2"
              >
                {showHidden ? "Nascondi di nuovo" : `Mostra nascosti (${hiddenCount})`}
              </button>
            )}
            <span className="font-mono text-mono-sm text-light-on-surface-variant">
              {items.length === catalogSize ? "IN CATALOGO" : `SU ${catalogSize} IN CATALOGO`}
            </span>
          </div>
        </section>

        <ManualAlbumManager
          albums={manualAlbums}
          onAdd={addManualAlbum}
          onRemove={removeManualAlbum}
          onImport={importManualAlbums}
          storageAvailable={storageAvailable}
        />

        {/* Filtri e vista */}
        <section
          aria-label="Filtri e modalità di visualizzazione"
          className="flex flex-col lg:flex-row lg:items-center lg:justify-end gap-gutter-md"
        >
          <div className="flex items-center gap-gutter-sm flex-wrap">
            <label htmlFor="month-select" className="sr-only">
              Filtra per mese
            </label>
            <select
              id="month-select"
              value={filters.month}
              onChange={(e) => setFilter("month", e.target.value)}
              className={selectClass}
            >
              <option value="Tutti">Tutti i mesi</option>
              {monthOptions.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>

            <label htmlFor="kind-select" className="sr-only">
              Filtra per formato
            </label>
            <select
              id="kind-select"
              value={filters.kind}
              onChange={(e) => setFilter("kind", e.target.value)}
              className={selectClass}
            >
              <option value="Tutti">Tutti i formati</option>
              {KIND_OPTIONS.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </select>

            <div
              className="inline-flex items-center p-1 rounded bg-light-surface-container border border-light-outline-variant"
              role="group"
              aria-label="Modalità di visualizzazione"
            >
              <button
                type="button"
                aria-pressed={view === "grid"}
                onClick={() => setView("grid")}
                className={view === "grid" ? viewOn : viewOff}
              >
                <span className="material-symbols-outlined text-base" aria-hidden="true">
                  grid_view
                </span>
                <span className="font-label text-label-md">Griglia</span>
              </button>
              <button
                type="button"
                aria-pressed={view === "list"}
                onClick={() => setView("list")}
                className={view === "list" ? viewOn : viewOff}
              >
                <span className="material-symbols-outlined text-base" aria-hidden="true">
                  view_list
                </span>
                <span className="font-label text-label-md">Lista</span>
              </button>
            </div>
          </div>
        </section>

        {/* Risultati */}
        {items.length === 0 ? (
          <section className="py-section flex flex-col items-center justify-center text-center gap-gutter-md bg-light-surface-container-low border border-light-outline-variant rounded p-gutter-xl">
            <span className="material-symbols-outlined text-4xl text-light-outline" aria-hidden="true">
              album
            </span>
            <div className="flex flex-col gap-gutter-xs">
              <h2 className="font-headline text-headline-md text-light-on-surface">
                {catalogAlbums.length === 0 ? "Nessun album nel catalogo" : "Nessun album trovato per questi filtri"}
              </h2>
              <p className="font-body text-body-md text-light-on-surface-variant">
                {catalogAlbums.length === 0
                  ? "Lancia gli script in /scripts per generare src/data/albums.json."
                  : "Prova a cambiare mese di uscita, formato o parola chiave."}
              </p>
              {hiddenMatches > 0 && (
                <p className="font-body text-body-md text-light-on-surface-variant">
                  {hiddenMatches === 1
                    ? "C'è 1 risultato corrispondente tra gli album nascosti."
                    : `Ci sono ${hiddenMatches} risultati corrispondenti tra gli album nascosti.`}
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-gutter-sm">
              {hiddenMatches > 0 && (
                <button
                  type="button"
                  onClick={() => setShowHidden(true)}
                  className="inline-flex items-center justify-center gap-gutter-sm px-gutter-md py-gutter-sm rounded-full border border-light-outline-variant text-light-on-surface hover:border-light-on-surface transition-colors duration-state-change"
                >
                  <span className="font-label text-label-lg">Mostra risultati nascosti</span>
                </button>
              )}
              {filters.query && (filters.month !== "Tutti" || filters.kind !== "Tutti") && (
                <button
                  type="button"
                  onClick={() => setFilters((f) => ({ ...f, month: "Tutti", kind: "Tutti" }))}
                  className="inline-flex items-center justify-center gap-gutter-sm px-gutter-md py-gutter-sm rounded-full border border-light-outline-variant text-light-on-surface hover:border-light-on-surface transition-colors duration-state-change"
                >
                  <span className="font-label text-label-lg">Cerca in tutto il catalogo</span>
                </button>
              )}
              {catalogAlbums.length > 0 && (
                <button
                  type="button"
                  onClick={() => setFilters(INITIAL_FILTERS)}
                  className="inline-flex items-center justify-center gap-gutter-sm px-gutter-md py-gutter-sm rounded-full bg-light-primary text-light-on-primary hover:bg-light-primary-container transition-colors duration-state-change ease-state-change"
                >
                  <span className="font-label text-label-lg">Azzera filtri</span>
                </button>
              )}
            </div>
          </section>
        ) : view === "grid" ? (
          <section
            aria-label="Griglia copertine"
            className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-gutter-lg items-stretch"
          >
            {items.map((album) => (
              <AlbumCard key={album.id} album={album} onOpen={setSelected} />
            ))}
          </section>
        ) : (
          <section aria-label="Lista compatta">
            <ul className="divide-y divide-light-outline-variant bg-light-surface-container-lowest border border-light-outline-variant rounded overflow-hidden">
              {items.map((album) => (
                <AlbumRow key={album.id} album={album} onOpen={setSelected} />
              ))}
            </ul>
          </section>
        )}
      </main>

      <footer className="border-t border-light-outline-variant bg-light-surface-container-low mt-auto">
        <div className="max-w-7xl mx-auto px-page-margin py-gutter-lg flex flex-col sm:flex-row items-center justify-between gap-gutter-md">
          <span className="font-mono text-mono-sm text-light-on-surface-variant">
            {APP_NAME} — ARCHIVIO RAP &amp; HIP HOP ITALIANO
          </span>
          <span className="font-body text-body-sm text-light-on-surface-variant">
            Dati da Spotify, Discogs, Deezer e MusicBrainz
          </span>
        </div>
      </footer>

      <AlbumModal
        album={selected}
        hidden={selected ? hiddenKeys.has(selected.key) : false}
        onToggleHidden={toggleHidden}
        onClose={closeModal}
      />
    </div>
  );
}
