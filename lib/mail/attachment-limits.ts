export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENTS_BYTES = 25 * 1024 * 1024;
export const MAX_ATTACHMENTS = 25;

/** Why these files cannot be sent, or null. `included` is forwarded content. */
export function attachmentError(
  files: ReadonlyArray<{ name: string; size: number }>,
  included = 0,
) {
  const large = files.find((file) => file.size > MAX_ATTACHMENT_BYTES);
  if (large) return `${large.name} is larger than 10 MB. Remove it to send.`;
  if (files.length > MAX_ATTACHMENTS) return "Attach up to 25 files.";
  const total = files.reduce((sum, file) => sum + file.size, included);
  if (total > MAX_ATTACHMENTS_BYTES) {
    return "Attachments are larger than 25 MB together. Remove a file to send.";
  }
  return null;
}
