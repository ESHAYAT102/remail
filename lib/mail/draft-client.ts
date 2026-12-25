import { uploadAttachments } from "./attachment-upload.ts";
import { attachmentError } from "./attachment-limits.ts";
import type { ComposeInput } from "./types";

/** Serverless requests stop at about 4.5 MB, including the message itself. */
const MAX_DIRECT_BYTES = 3 * 1024 * 1024;
const KEEPALIVE_BYTES = 48 * 1024;

// Undo can reopen a queued draft before its POST completes. Serialize writes
// across the queue and editor so a slow upload can't restore old content or
// recreate the draft after discard.
const writes = new Map<string, Promise<unknown>>();

async function writeDraft<T>(account: string, id: string | undefined, run: () => Promise<T>) {
  if (!id) return run();
  const key = JSON.stringify([account, id]);
  const previous = writes.get(key);
  const current = previous ? previous.then(run, run) : run();
  writes.set(key, current);
  try {
    return await current;
  } finally {
    if (writes.get(key) === current) writes.delete(key);
  }
}

async function draftBody(accountId: string, input: ComposeInput, files: File[]) {
  const problem = attachmentError(files);
  if (problem) throw new Error(problem);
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
  if (input.forwardOf) form.set("forwardOf", input.forwardOf);
  if (input.draftId) form.set("draftId", input.draftId);
  if (input.sendId) form.set("sendId", input.sendId);
  const fields = new Blob([...form.values()]).size;
  const size = files.reduce((sum, file) => sum + file.size, fields);
  if (files.length && size > MAX_DIRECT_BYTES) {
    form.set(
      "attachmentUploadIds",
      (await uploadAttachments(files, accountId)).join(","),
    );
  } else {
    for (const file of files) form.append("files", file);
  }
  return { body: form, keepalive: size < KEEPALIVE_BYTES };
}

async function postDraft(accountId: string, input: ComposeInput, files: File[]) {
  try {
    return await fetch(
      `/api/mail/drafts?account=${encodeURIComponent(accountId)}`,
      { method: "POST", ...await draftBody(accountId, input, files) },
    );
  } catch (error) {
    // Browsers report a lost connection as a TypeError with internal wording.
    if (!(error instanceof TypeError)) throw error;
    throw new Error(
      "Unable to save this draft. Check your connection and try again.",
      { cause: error },
    );
  }
}

export async function persistDraft(
  accountId: string,
  input: ComposeInput,
  files: File[],
): Promise<string> {
  return writeDraft(accountId, input.draftId, () => saveDraft(accountId, input, files));
}

async function saveDraft(accountId: string, input: ComposeInput, files: File[]): Promise<string> {
  const response = await postDraft(accountId, input, files);
  const result = (await response.json().catch(() => null)) as {
    id?: string;
    error?: string;
  } | null;
  if (!response.ok || !result?.id) {
    throw new Error(result?.error ?? "Unable to save this draft.");
  }
  return result.id;
}

export async function removeDraft(accountId: string, draftId: string) {
  const params = new URLSearchParams({ account: accountId, id: draftId });
  const response = await writeDraft(accountId, draftId, () =>
    fetch(`/api/mail/drafts?${params}`, { method: "DELETE" }),
  );
  if (!response.ok && response.status !== 404) {
    throw new Error("Unable to discard this draft.");
  }
}
