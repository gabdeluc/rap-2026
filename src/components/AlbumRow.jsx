import Cover from "./Cover";

export default function AlbumRow({ album, onOpen }) {
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(album)}
        className="w-full text-left flex items-center justify-between gap-gutter-md px-gutter-md py-3 hover:bg-light-surface-container-low transition-colors duration-state-change focus-visible:outline focus-visible:outline-2 focus-visible:outline-light-primary"
      >
        <div className="flex items-center gap-gutter-md min-w-0">
          <span className="font-mono text-mono-sm text-light-on-surface-variant tabular-nums w-16 shrink-0">
            {album.shortDate}
          </span>
          <Cover
            srcs={album.covers}
            alt={`Copertina di ${album.title}`}
            className="w-11 h-11 rounded-sm object-cover bg-light-surface-container shrink-0"
            iconClassName="text-xl"
          />
          <div className="min-w-0">
            <p className="font-title text-title-sm text-light-on-surface truncate">{album.title}</p>
            <p className="font-body text-body-sm text-light-on-surface-variant truncate">
              {album.artist}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-gutter-md shrink-0">
          {album.editionLabel ? (
            <span className="inline-flex items-center gap-1 px-2 py-1 rounded-sm bg-amber-300 text-amber-950 border border-amber-950 font-mono text-mono-sm font-bold uppercase">
              <span className="material-symbols-outlined text-sm" aria-hidden="true">auto_awesome</span>
              DELUXE
            </span>
          ) : (
            <span className="inline-flex px-2 py-0.5 rounded-sm bg-light-surface-container text-light-on-surface font-mono text-mono-sm uppercase">
              {album.kind}
            </span>
          )}
        </div>
      </button>
    </li>
  );
}
