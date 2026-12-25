/** Matches the chunk limit in lib/data/compose-attachments.ts. */
const CHUNK_BYTES = 1024 * 1024;

/**
 * Uploads files in pieces small enough for a serverless request and returns
 * the ids to send in `attachmentUploadIds`.
 */
export async function uploadAttachments(files: File[], accountId: string) {
  const uploadIds: string[] = [];
  for (const file of files) {
    const uploadId = crypto.randomUUID();
    uploadIds.push(uploadId);
    const chunks = Math.max(1, Math.ceil(file.size / CHUNK_BYTES));
    for (let chunk = 0; chunk < chunks; chunk += 1) {
      const params = new URLSearchParams({
        account: accountId,
        upload: uploadId,
        chunk: String(chunk),
      });
      const response = await fetch(`/api/mail/attachment-uploads?${params}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-File-Name": encodeURIComponent(file.name),
          "X-File-Type": file.type || "application/octet-stream",
          "X-File-Size": String(file.size),
        },
        body: file.slice(chunk * CHUNK_BYTES, (chunk + 1) * CHUNK_BYTES),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(payload?.error ?? `Unable to upload ${file.name}.`);
      }
    }
  }
  return uploadIds;
}
