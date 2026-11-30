"use client";

import { useEffect, useId, useRef, useState, type ClipboardEvent, type FormEvent } from "react";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import { CRM_INTERNAL_STICKERS, type CrmInternalStickerId } from "@/lib/crm-internal-stickers";
import { CRM_INTERNAL_FILE_ACCEPT, validateCrmInternalFile, type CrmInternalMessage } from "@/lib/crm-internal-types";
import ComposerTools, { COMPOSER_EMOJIS } from "../composer-tools";
import { Button } from "../crm-ui";
import styles from "./internal-composer.module.css";

const MAX_MESSAGE_LENGTH = 4_096;
const sizeFormat = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 1 });
type Sticker = (typeof CRM_INTERNAL_STICKERS)[number];
type DraftAttachment = { file: File } | { stickerId: CrmInternalStickerId };

export type InternalDraft = { text: string; requestId: string | null; attachment: DraftAttachment | null };
export const EMPTY_INTERNAL_DRAFT: InternalDraft = { text: "", requestId: null, attachment: null };

function formatSize(bytes: number) {
  return bytes >= 1024 * 1024 ? `${sizeFormat.format(bytes / (1024 * 1024))} MB` : `${sizeFormat.format(bytes / 1024)} KB`;
}

function StickerTile({ sticker, labelled = true }: { sticker: Sticker; labelled?: boolean }) {
  return <span className={styles.sticker} data-tone={sticker.tone} role={labelled ? "img" : undefined} aria-label={labelled ? `Sticker: ${sticker.label}` : undefined} aria-hidden={!labelled || undefined}>
    <span aria-hidden="true">{sticker.symbol}</span><strong>{sticker.label}</strong>
  </span>;
}

function ImageThumbnail({ file }: { file: File }) {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const element = image.current;
    if (!element) return;
    const url = URL.createObjectURL(file);
    element.src = url;
    return () => { element.removeAttribute("src"); URL.revokeObjectURL(url); };
  }, [file]);
  // eslint-disable-next-line @next/next/no-img-element -- File preview from this browser's object URL.
  return <img ref={image} className={styles.thumbnail} alt="" />;
}

type Props = {
  peerId: number;
  peerName: string;
  draft: InternalDraft;
  disabled: boolean;
  sending: boolean;
  sendError: string;
  onChange: (draft: InternalDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => Promise<void>;
};

export default function InternalComposer({ peerId, peerName, draft, disabled, sending, sendError, onChange, onSubmit }: Props) {
  const [picker, setPicker] = useState<"emoji" | "sticker" | null>(null);
  const [attachmentError, setAttachmentError] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const emojiButton = useRef<HTMLButtonElement>(null);
  const stickerButton = useRef<HTMLButtonElement>(null);
  const messageInputId = useId();
  const pickerId = `${messageInputId}-picker`;
  const file = draft.attachment && "file" in draft.attachment ? draft.attachment.file : null;
  const stickerId = draft.attachment && "stickerId" in draft.attachment ? draft.attachment.stickerId : null;
  const sticker = CRM_INTERNAL_STICKERS.find(item => item.id === stickerId);

  function patch(next: Partial<InternalDraft>) {
    onChange({ ...draft, ...next, requestId: null });
  }

  function attach(file: File) {
    if (disabled) return;
    const error = validateCrmInternalFile(file);
    setAttachmentError(error ?? "");
    if (!error) { patch({ attachment: { file } }); setPicker(null); }
  }

  function paste(event: ClipboardEvent<HTMLFormElement>) {
    if (disabled) return;
    const image = Array.from(event.clipboardData.files).find(file => file.type.startsWith("image/"))
      ?? Array.from(event.clipboardData.items).find(item => item.kind === "file" && item.type.startsWith("image/"))?.getAsFile();
    if (!image) return;
    event.preventDefault();
    attach(image);
  }

  function insertEmoji(emoji: string) {
    const element = input.current;
    const start = element?.selectionStart ?? draft.text.length;
    const end = element?.selectionEnd ?? start;
    const text = `${draft.text.slice(0, start)}${emoji}${draft.text.slice(end)}`;
    if (text.length > MAX_MESSAGE_LENGTH) return;
    patch({ text });
    setPicker(null);
    element?.focus({ preventScroll: true });
    window.requestAnimationFrame(() => element?.setSelectionRange(start + emoji.length, start + emoji.length));
  }

  return <form className={styles.composer} onSubmit={event => void onSubmit(event)} onPaste={paste} onKeyDown={event => {
    if (event.key === "Escape" && picker && !disabled) {
      event.preventDefault();
      setPicker(null);
      (picker === "emoji" ? emojiButton : stickerButton).current?.focus({ preventScroll: true });
    }
  }}>
    {sendError && <p className={styles.error} role="alert">{sendError}</p>}
    {attachmentError && <p className={styles.error} role="alert">{attachmentError}</p>}
    {(file || sticker) && <div className={styles.attachmentPreview} role="group" aria-label="Adjunto listo para enviar">
      {file?.type.startsWith("image/") && <ImageThumbnail file={file} />}
      {file && <div className={styles.fileName}><strong>{file.name}</strong><small>{formatSize(file.size)}</small></div>}
      {sticker && <div className={styles.fileName}><strong><span aria-hidden="true">{sticker.symbol}</span> {sticker.label}</strong><small>Sticker</small></div>}
      <Button type="button" className={styles.iconButton} variant="ghost" aria-label="Quitar adjunto" title="Quitar adjunto" disabled={disabled} onClick={() => { patch({ attachment: null }); setAttachmentError(""); }}><DashboardIcon name="close" /></Button>
    </div>}
    <div className={styles.tools} role="group" aria-label="Adjuntos y expresiones">
      <input ref={fileInput} type="file" hidden accept={CRM_INTERNAL_FILE_ACCEPT} disabled={disabled} onChange={event => {
        const selected = event.currentTarget.files?.[0];
        if (selected) attach(selected);
        event.currentTarget.value = "";
      }} />
      <Button type="button" className={styles.iconButton} variant="ghost" aria-label="Adjuntar archivo" title="Adjuntar archivo" disabled={disabled} onClick={() => { setPicker(null); fileInput.current?.click(); }}><DashboardIcon name="document-add" /></Button>
      <button ref={emojiButton} type="button" className={styles.iconButton} aria-label="Emojis" title="Emojis" aria-expanded={!disabled && picker === "emoji"} aria-controls={!disabled && picker === "emoji" ? pickerId : undefined} disabled={disabled} onClick={() => setPicker(value => value === "emoji" ? null : "emoji")}><span aria-hidden="true">☺</span></button>
      <button ref={stickerButton} type="button" className={styles.iconButton} aria-label="Stickers" title="Stickers" aria-expanded={!disabled && picker === "sticker"} aria-controls={!disabled && picker === "sticker" ? pickerId : undefined} disabled={disabled} onClick={() => setPicker(value => value === "sticker" ? null : "sticker")}><DashboardIcon name="star" /></button>
      <ComposerTools className={styles.audioTools} conversationId={String(peerId)} disabled={disabled} audioDisabled={Boolean(draft.attachment)} emojiAvailable={false} rawAudio onAudio={attach} onEmoji={insertEmoji} />
      {picker && !disabled && <div id={pickerId} className={styles.picker} role="group" aria-label={picker === "emoji" ? "Emojis disponibles" : "Stickers disponibles"}>
        {picker === "emoji" ? <div className={styles.emojiGrid}>{COMPOSER_EMOJIS.map(([emoji, label]) => <Button type="button" variant="ghost" key={emoji} aria-label={label} onClick={() => insertEmoji(emoji)}>{emoji}</Button>)}</div>
          : <div className={styles.stickerGrid}>{CRM_INTERNAL_STICKERS.map(item => <Button type="button" variant="ghost" key={item.id} aria-label={item.label} onClick={() => {
            patch({ attachment: { stickerId: item.id } }); setAttachmentError(""); setPicker(null); input.current?.focus({ preventScroll: true });
          }}><StickerTile sticker={item} labelled={false} /></Button>)}</div>}
      </div>}
    </div>
    <label className={styles.screenReaderOnly} htmlFor={messageInputId}>Mensaje para {peerName}</label>
    <div className={styles.controls}>
      <textarea ref={input} id={messageInputId} rows={1} maxLength={MAX_MESSAGE_LENGTH} placeholder="Escribe un mensaje…" disabled={disabled} value={draft.text} onChange={event => patch({ text: event.target.value })}
        onKeyDown={event => {
          if (event.key !== "Enter" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          if (!event.repeat && (draft.text.trim() || draft.attachment)) event.currentTarget.form?.requestSubmit();
        }} />
      <Button type="submit" className={styles.sendButton} disabled={disabled || (!draft.text.trim() && !draft.attachment)}><DashboardIcon name="send" />{sending ? "Enviando…" : "Enviar"}</Button>
    </div>
  </form>;
}

export function InternalMessageBody({ message, onMediaLoad }: { message: CrmInternalMessage; onMediaLoad?: () => void }) {
  const attachment = message.attachment;
  const file = attachment?.kind !== "sticker" ? attachment : null;
  const stickerId = attachment?.kind === "sticker" ? attachment.stickerId : null;
  const sticker = CRM_INTERNAL_STICKERS.find(item => item.id === stickerId);
  return <>
    {sticker && <StickerTile sticker={sticker} />}
    {file && <div className={styles.media}>
      {/* eslint-disable-next-line @next/next/no-img-element -- Private same-origin source needs the viewer's session. */}
      {file.kind === "image" && <img className={styles.mediaImage} src={file.url} alt={file.name} loading="lazy" onLoad={onMediaLoad} />}
      {file.kind === "audio" && <audio src={file.url} controls preload="none" aria-label={`Audio: ${file.name}`} />}
      {file.kind === "video" && <video src={file.url} controls preload="none" playsInline aria-label={`Video: ${file.name}`} onLoadedMetadata={onMediaLoad} />}
      <a className={styles.download} href={file.url} download={file.name} aria-label={`Descargar ${file.name}`}><DashboardIcon name="download" /><span>{file.name}</span><small>{formatSize(file.size)}</small></a>
    </div>}
    {message.text && <p>{message.text}</p>}
  </>;
}
