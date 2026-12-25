/** Header values are Latin-1 only, so other names use the RFC 5987 form. */
export function attachmentDisposition(filename: string) {
  const name = filename.toWellFormed().replace(/[\u0000-\u001f\u007f]/g, "") || "attachment";
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
