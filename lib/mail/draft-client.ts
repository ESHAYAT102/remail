import type { ComposeInput } from "./types";

export function composeFields(input: ComposeInput) {
  const form = new FormData();
  if (input.from) form.set("from", input.from);
  form.set("to", input.to);
  form.set("cc", input.cc ?? "");
  form.set("bcc", input.bcc ?? "");
  form.set("subject", input.subject);
  form.set("text", input.text);
  if (input.html) form.set("html", input.html);
  if (input.inReplyTo) form.set("inReplyTo", input.inReplyTo);
  if (input.threadId) form.set("threadId", input.threadId);
  if (input.draftId) form.set("draftId", input.draftId);
  if (input.draftVersion) form.set("draftVersion", input.draftVersion);
  return form;
}

async function uploadComposeAttachments(files: File[], accountId: string) {
  const chunkSize = 1024 * 1024;
  const uploadIds: string[] = [];
  for (const file of files) {
    const uploadId = crypto.randomUUID();
    uploadIds.push(uploadId);
    for (let offset = 0, chunk = 0; offset < file.size || (file.size === 0 && chunk === 0); offset += chunkSize, chunk += 1) {
      const response = await fetch(
        `/api/mail/attachment-uploads?account=${encodeURIComponent(accountId)}&upload=${uploadId}&chunk=${chunk}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream",
            "X-File-Name": encodeURIComponent(file.name),
            "X-File-Type": file.type || "application/octet-stream",
            "X-File-Size": String(file.size),
          },
          body: file.slice(offset, Math.min(file.size, offset + chunkSize)),
        },
      );
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? `Unable to upload ${file.name}.`);
      }
      if (file.size === 0) break;
    }
  }
  return uploadIds;
}

async function saveDraft(
  accountId: string,
  input: ComposeInput,
  files: File[],
  demoMode: boolean,
) {
  const body = composeFields(input);
  if (files.length && !demoMode) {
    if (files.length > 25 || files.some((file) => file.size > 10 * 1024 * 1024) ||
        files.reduce((total, file) => total + file.size, 0) > 25 * 1024 * 1024) {
      throw new Error("Attach up to 25 files, 10 MB each and 25 MB in total.");
    }
    body.set("attachmentUploadIds", (await uploadComposeAttachments(files, accountId)).join(","));
  } else {
    // Local demo providers have no database for chunk storage.
    for (const file of files) body.append("files", file);
  }
  const response = await fetch(
    `/api/mail/drafts?account=${encodeURIComponent(accountId)}`,
    { method: "POST", body },
  );
  const result = (await response.json().catch(() => null)) as {
    id?: string;
    version?: string;
    error?: string;
  } | null;
  if (!response.ok || !result?.id) {
    throw new Error(result?.error ?? "Unable to save this draft.");
  }
  return { id: result.id, version: result.version };
}

export async function persistDraft(accountId: string, input: ComposeInput, files: File[], demoMode = false) {
  return (await saveDraft(accountId, input, files, demoMode)).id;
}

export async function saveQueuedDraft(accountId: string, input: ComposeInput, files: File[], demoMode: boolean) {
  // Give a reply's recovery copy its own thread, separate from the live conversation.
  const draft = await saveDraft(accountId, { ...input, threadId: undefined, draftVersion: undefined }, files, demoMode);
  if (!draft.version) throw new Error("Message saved in Drafts. Reload before sending.");
  return { ...input, draftId: draft.id, draftVersion: draft.version };
}

export async function removeDraft(accountId: string, draftId: string) {
  const params = new URLSearchParams({ account: accountId, id: draftId });
  const response = await fetch(`/api/mail/drafts?${params}`, {
    method: "DELETE",
  });
  if (!response.ok && response.status !== 404) {
    throw new Error("Unable to discard this draft.");
  }
}
