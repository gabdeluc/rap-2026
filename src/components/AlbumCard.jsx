import Cover from "./Cover";

export default function AlbumCard({ album, onOpen }) {
  return (
    <button
      type="button"
      onClick={() => onOpen(album)}
      className="group flex flex-col h-full text-left bg-light-surface-container-lowest border border-light-outline-variant rounded p-3 hover:border-light-on-surface transition-colors duration-cover-hover ease-cover-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-light-primary"
    >
      <div className="relative aspect-square w-full overflow-hidden rounded-sm bg-light-surface-container mb-3">
        <Cover
          srcs={album.covers}
          alt={`Copertina di ${album.title} di ${album.artist}`}
          className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-cover-hover ease-cover-hover"
          iconClassName="text-5xl"
        />
        {album.editionLabel ? (
          <span className="absolute top-2 left-2 z-10 inline-flex items-center gap-1 px-2.5 py-1 rounded-sm bg-amber-300 text-amber-950 border-2 border-amber-950 shadow-lg font-mono text-mono-sm font-extrabold uppercase tracking-wide">
            <span className="material-symbols-outlined text-base" aria-hidden="true">auto_awesome</span>
            EDIZIONE DELUXE
          </span>
        ) : (
          <span className="absolute top-2 left-2 z-10 px-1.5 py-0.5 rounded-sm bg-light-inverse-surface text-light-inverse-on-surface font-mono text-mono-sm uppercase">
            {album.kind}
          </span>
        )}
        {album.isNew && (
          <span className="absolute top-2 right-2 z-10 px-1.5 py-0.5 rounded-sm bg-light-primary text-light-on-primary font-mono text-mono-sm">
            NUOVO
          </span>
        )}
      </div>
      <header className="flex flex-col gap-0.5 mb-auto">
        <h3 className="font-title text-title-md text-light-on-surface group-hover:text-light-primary transition-colors duration-state-change">
          {album.title}
        </h3>
        <p className="font-body text-body-sm text-light-on-surface-variant">{album.artist}</p>
      </header>
      <div className="mt-3 pt-2 border-t border-light-outline-variant">
        <span className="font-mono text-mono-sm text-light-on-surface-variant tabular-nums">
          {album.shortDate}
        </span>
      </div>
    </button>
  );
}
