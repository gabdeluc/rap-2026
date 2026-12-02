import { useRef, useState } from "react";
import { KIND_OPTIONS } from "../lib/albums";
import { parseManualBackup, serializeManualBackup } from "../lib/manualAlbums";

const emptyDraft = { title: "", artist: "", date: "", kind: "album", genre: "", cover: "" };
const inputClass = "w-full px-3 py-2 rounded bg-light-surface-container-lowest border border-light-outline-variant text-light-on-surface placeholder:text-light-outline focus:border-light-on-surface focus:ring-0";
const actionClass = "inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-full border border-light-outline-variant text-light-on-surface font-label text-label-md hover:border-light-on-surface transition-colors";

export default function ManualAlbumManager({ albums, onAdd, onRemove, onImport, storageAvailable }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(emptyDraft);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const fileRef = useRef(null);

  function update(field, value) {
    setDraft((current) => ({ ...current, [field]: value }));
  }

  function submit(event) {
    event.preventDefault();
    setError("");
    setFeedback("");
    const result = onAdd(draft);
    if (!result?.ok) {
      setError(result?.error ?? "Non è stato possibile aggiungere l'album.");
      return;
    }
    setDraft(emptyDraft);
    setFeedback("Album aggiunto al registro.");
  }

  function exportRegistry() {
    const blob = new Blob([serializeManualBackup(albums)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "rap-2026-registro-manuale.json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setFeedback("Backup del registro scaricato.");
    setError("");
  }

  async function importRegistry(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError("");
    setFeedback("");
    if (file.size > 2_000_000) {
      setError("Il file supera il limite di 2 MB.");
      return;
    }
    try {
      const imported = parseManualBackup(await file.text());
      const result = onImport(imported);
      if (!result?.ok) throw new Error(result?.error ?? "Importazione non riuscita.");
      setFeedback(`Importazione completata: ${result.added} album aggiunti; i duplicati sono stati saltati.`);
    } catch (importError) {
      setError(importError instanceof Error ? importError.message : "File non valido.");
    }
  }

  return (
    <section className="rounded-md border border-light-outline-variant bg-light-surface-container-lowest p-gutter-md">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-gutter-md">
        <div>
          <h2 className="font-headline text-headline-sm text-light-on-surface">Registro manuale</h2>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            {albums.length} {albums.length === 1 ? "album salvato" : "album salvati"} in questo browser.
            {" "}Esporta un backup per trasferirli o conservarli.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-gutter-sm">
          <button type="button" className={actionClass} onClick={() => { setOpen((value) => !value); setError(""); }} aria-expanded={open}>
            <span className="material-symbols-outlined text-base" aria-hidden="true">add</span>
            {open ? "Chiudi form" : "Aggiungi album"}
          </button>
          <button type="button" className={actionClass} onClick={exportRegistry} disabled={albums.length === 0}>
            Esporta JSON
          </button>
          <button type="button" className={actionClass} onClick={() => fileRef.current?.click()}>
            Importa backup
          </button>
          <input ref={fileRef} type="file" accept="application/json,.json" className="sr-only" onChange={importRegistry} aria-label="Seleziona un backup JSON del registro manuale" />
        </div>
      </div>

      {!storageAvailable && (
        <p role="status" className="mt-3 rounded border border-amber-700 bg-amber-50 px-3 py-2 font-body text-body-sm text-amber-950">
          Il browser non consente il salvataggio locale: gli album rimarranno disponibili solo finché questa pagina resta aperta. Scarica spesso il backup JSON.
        </p>
      )}
      {error && <p role="alert" className="mt-3 font-body text-body-sm text-red-800">{error}</p>}
      {feedback && <p role="status" className="mt-3 font-body text-body-sm text-light-on-surface-variant">{feedback}</p>}

      {open && (
        <form onSubmit={submit} className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-gutter-md border-t border-light-outline-variant pt-4">
          <label className="font-label text-label-md text-light-on-surface">
            Titolo <span aria-hidden="true">*</span>
            <input className={inputClass} value={draft.title} onChange={(event) => update("title", event.target.value)} required maxLength={160} autoComplete="off" />
          </label>
          <label className="font-label text-label-md text-light-on-surface">
            Artista / crediti <span aria-hidden="true">*</span>
            <input className={inputClass} value={draft.artist} onChange={(event) => update("artist", event.target.value)} required maxLength={120} autoComplete="off" />
          </label>
          <label className="font-label text-label-md text-light-on-surface">
            Data uscita (facoltativa)
            <input className={inputClass} value={draft.date} onChange={(event) => update("date", event.target.value)} placeholder="2026, 2026-04 o 2026-04-18" inputMode="numeric" />
            <span className="mt-1 block font-body text-body-xs text-light-on-surface-variant">Se la lasci vuota, verrà registrato solo l'anno 2026.</span>
          </label>
          <label className="font-label text-label-md text-light-on-surface">
            Formato
            <select className={inputClass} value={draft.kind} onChange={(event) => update("kind", event.target.value)}>
              {KIND_OPTIONS.map((kind) => <option key={kind.value} value={kind.value}>{kind.label}</option>)}
            </select>
          </label>
          <label className="font-label text-label-md text-light-on-surface">
            Genere / sottogenere (facoltativo)
            <input className={inputClass} value={draft.genre} onChange={(event) => update("genre", event.target.value)} maxLength={100} placeholder="Rap, drill, boom bap…" />
          </label>
          <label className="font-label text-label-md text-light-on-surface">
            Copertina HTTPS (facoltativa)
            <input className={inputClass} type="url" value={draft.cover} onChange={(event) => update("cover", event.target.value)} placeholder="https://…" />
          </label>
          <div className="sm:col-span-2 flex flex-wrap items-center gap-gutter-sm">
            <button type="submit" className="inline-flex items-center justify-center px-4 py-2 rounded-full bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container transition-colors">Salva nel registro</button>
            <span className="font-body text-body-sm text-light-on-surface-variant">I dati restano sul dispositivo; il backup JSON serve per spostarli o recuperarli.</span>
          </div>
        </form>
      )}

      {albums.length > 0 && (
        <ul className="mt-4 divide-y divide-light-outline-variant border-t border-light-outline-variant">
          {albums.map((album) => (
            <li key={album.id} className="flex items-center justify-between gap-gutter-md py-2.5">
              <div className="min-w-0">
                <p className="truncate font-title text-title-sm text-light-on-surface">{album.title}</p>
                <p className="truncate font-body text-body-sm text-light-on-surface-variant">{album.artist} · {album.date}</p>
              </div>
              <button type="button" className="shrink-0 px-3 py-1 rounded-full border border-light-outline-variant font-label text-label-sm text-light-on-surface-variant hover:text-red-800 hover:border-red-800" onClick={() => onRemove(album.id)} aria-label={`Rimuovi ${album.title} di ${album.artist}`}>
                Rimuovi
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
