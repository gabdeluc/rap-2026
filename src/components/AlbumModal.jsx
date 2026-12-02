import { useEffect, useRef } from "react";
import Cover from "./Cover";

const SOURCE_LABELS = {
  spotify: "Spotify",
  musicbrainz: "MusicBrainz",
  deezer: "Deezer",
  discogs: "Discogs",
  manual: "Inserito manualmente",
};

export default function AlbumModal({ album, hidden, onToggleHidden, onClose }) {
  const closeRef = useRef(null);

  useEffect(() => {
    if (!album) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKey);
    closeRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKey);
    };
  }, [album, onClose]);

  if (!album) return null;

  const links = [
    { label: "Spotify", url: album.spUrl },
    { label: "Deezer", url: album.dzUrl },
    { label: "Discogs", url: album.dcUrl },
    { label: "MusicBrainz", url: album.mbUrl },
  ].filter((l) => l.url);

  const sources = (album.sources ?? []).map((s) => SOURCE_LABELS[s] ?? s).join(", ");

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-gutter-md bg-light-inverse-surface/60"
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-light-surface-container-lowest border border-light-outline-variant rounded-md max-w-lg w-full p-gutter-lg flex flex-col gap-gutter-md max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-gutter-md">
          <div className="flex items-center gap-gutter-md min-w-0">
            <Cover
              srcs={album.covers}
              alt={`Copertina di ${album.title}`}
              className="w-20 h-20 rounded-sm object-cover bg-light-surface-container shrink-0"
              iconClassName="text-3xl"
            />
            <div className="flex flex-col gap-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                {album.editionLabel && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm bg-amber-300 text-amber-950 border-2 border-amber-950 font-mono text-mono-sm font-extrabold uppercase">
                    <span className="material-symbols-outlined text-sm" aria-hidden="true">auto_awesome</span>
                    EDIZIONE DELUXE
                  </span>
                )}
                <span className="font-mono text-mono-sm text-light-primary uppercase">
                  {album.kind} · {album.fullDate}
                </span>
              </div>
              <h2 id="modal-title" className="font-headline text-headline-md text-light-on-surface">
                {album.title}
              </h2>
              <p className="font-title text-title-sm text-light-on-surface-variant">{album.artist}</p>
            </div>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Chiudi scheda"
            className="inline-flex items-center justify-center w-8 h-8 shrink-0 rounded-full border border-light-outline-variant text-light-on-surface-variant hover:text-light-on-surface hover:border-light-on-surface transition-colors"
          >
            <span className="material-symbols-outlined text-lg" aria-hidden="true">
              close
            </span>
          </button>
        </div>

        <div className="border-t border-light-outline-variant pt-gutter-md flex flex-col gap-gutter-sm">
          <span className="font-label text-label-sm text-light-on-surface-variant">
            Ascolta e approfondisci
          </span>
          {links.length ? (
            <div className="flex flex-wrap gap-gutter-sm">
              {links.map((l) => (
                <a
                  key={l.label}
                  href={l.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 px-gutter-md py-1.5 rounded-full border border-light-outline-variant text-light-on-surface font-label text-label-md hover:border-light-on-surface transition-colors duration-state-change"
                >
                  {l.label}
                  <span className="material-symbols-outlined text-base" aria-hidden="true">
                    open_in_new
                  </span>
                </a>
              ))}
            </div>
          ) : (
            <p className="font-body text-body-md text-light-on-surface-variant">
              Nessun link disponibile per questo album.
            </p>
          )}
          {album.dateIsPartial && (
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Data incompleta: le fonti indicano solo l’anno o il mese di uscita.
            </p>
          )}
        </div>

        <div className="border-t border-light-outline-variant pt-gutter-md flex items-center justify-between gap-gutter-md">
          <span className="font-mono text-mono-sm text-light-on-surface-variant">
            {sources ? `Fonti: ${sources}` : ""}
          </span>
          <div className="flex items-center gap-gutter-sm">
            <button
              type="button"
              onClick={() => {
                onToggleHidden(album.key);
                onClose();
              }}
              className="inline-flex items-center gap-1.5 px-gutter-md py-1.5 rounded-full border border-light-outline-variant text-light-on-surface-variant font-label text-label-md hover:border-light-on-surface hover:text-light-on-surface transition-colors duration-state-change"
            >
              <span className="material-symbols-outlined text-base" aria-hidden="true">
                {hidden ? "visibility" : "visibility_off"}
              </span>
              {hidden ? "Ripristina" : "Nascondi"}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center justify-center px-gutter-md py-1.5 rounded-full bg-light-inverse-surface text-light-inverse-on-surface font-label text-label-md"
            >
              Chiudi
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
