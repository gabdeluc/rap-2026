import { useState } from "react";

// Copertina con alternative: se la prima immagine non si carica prova la
// successiva; se falliscono tutte mostra un segnaposto.
export default function Cover({ srcs = [], alt, className = "", iconClassName = "text-3xl" }) {
  const [index, setIndex] = useState(0);
  const src = srcs[index];

  if (!src) {
    return (
      <div
        role="img"
        aria-label={alt}
        className={`flex items-center justify-center bg-light-surface-container text-light-outline ${className}`}
      >
        <span className={`material-symbols-outlined ${iconClassName}`} aria-hidden="true">
          album
        </span>
      </div>
    );
  }

  return (
    <img
      key={src}
      src={src}
      alt={alt}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setIndex((i) => i + 1)}
      className={className}
    />
  );
}