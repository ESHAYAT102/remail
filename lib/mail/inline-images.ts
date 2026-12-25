import type { Attachment } from "./types";

/** A sender can mark an ordinary attachment inline without using it. */
export function isShownInBody(file: Attachment, html?: string) {
  const cid = file.contentId?.replace(/^<|>$/g, "");
  return Boolean(cid && html?.includes(`cid:${cid}`));
}

/** Mailbox refreshes deserialize new objects for the same immutable files. */
export function sameInlineImages(previous: Attachment[], next: Attachment[]) {
  return previous.length === next.length && previous.every((file, index) => {
    const other = next[index];
    return file.id === other.id &&
      file.contentId === other.contentId &&
      file.filename === other.filename &&
      file.mimeType === other.mimeType &&
      file.size === other.size &&
      file.content === other.content;
  });
}
