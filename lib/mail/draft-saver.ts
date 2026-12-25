import type { ComposeInput } from "./types";

export type DraftStatus = "" | "saving" | "saved" | "error";

// Files are immutable. A replacement can have identical metadata and different
// bytes, so compare object identity without reading megabytes on every edit.
const fileIds = new WeakMap<File, number>();
let lastFileId = 0;

function fileId(file: File) {
  let id = fileIds.get(file);
  if (id === undefined) {
    id = ++lastFileId;
    fileIds.set(file, id);
  }
  return id;
}

export function draftFingerprint(input: ComposeInput, files: readonly File[]) {
  return JSON.stringify([
    input.from ?? "",
    input.to,
    input.cc ?? "",
    input.bcc ?? "",
    input.subject,
    input.text,
    input.html ?? "",
    input.inReplyTo ?? "",
    input.threadId ?? "",
    input.forwardOf ?? "",
    input.sendId ?? "",
    files.map(fileId),
  ]);
}

/** Keep the delivery key until a payload field actually changes. */
export function editDraftFields(input: ComposeInput, patch: Partial<ComposeInput>) {
  const next = { ...input, ...patch };
  if (input.sendId && draftFingerprint(input, []) !== draftFingerprint(next, [])) {
    delete next.sendId;
  }
  return next;
}

type Snapshot = { input: ComposeInput; files: File[]; fingerprint: string };

/**
 * Saves one composer's draft. Saves run one at a time against a single draft
 * id, so sending or discarding can wait for the last one instead of racing it
 * and leaving a stray copy in Drafts.
 */
export function createDraftSaver(options: {
  draftId?: string;
  save: (input: ComposeInput, files: File[]) => Promise<string>;
  remove: (draftId: string) => Promise<void>;
  onStatus?: (status: DraftStatus) => void;
  onSaved?: (fingerprint: string, draftId: string) => void;
}) {
  let draftId = options.draftId;
  let savedFingerprint: string | null = null;
  let savingFingerprint: string | null = null;
  let wanted: Snapshot | null = null;
  let running: Promise<void> | null = null;
  let closed = false;

  const run = async () => {
    while (wanted) {
      const next = wanted;
      wanted = null;
      savingFingerprint = next.fingerprint;
      options.onStatus?.("saving");
      try {
        draftId = await options.save({ ...next.input, draftId }, next.files);
      } catch (error) {
        if (wanted) continue;
        options.onStatus?.("error");
        throw error;
      } finally {
        savingFingerprint = null;
      }
      savedFingerprint = next.fingerprint;
      options.onSaved?.(next.fingerprint, draftId);
      options.onStatus?.("saved");
    }
  };

  const settle = async () => {
    closed = true;
    wanted = null;
    await running?.catch(() => undefined);
  };

  return {
    /** Resolves once this content is stored; rejects if it could not be. */
    save(input: ComposeInput, files: File[]): Promise<void> {
      if (closed) return Promise.resolve();
      const fingerprint = draftFingerprint(input, files);
      if (!running && fingerprint === savedFingerprint) return Promise.resolve();
      if (running && fingerprint === savingFingerprint) {
        // Closing with the in-flight version supersedes any intervening edit.
        wanted = null;
        return running;
      }
      wanted = { input, files, fingerprint };
      running ??= run().finally(() => {
        running = null;
      });
      return running;
    },
    /** Stops saving and returns the draft that a send should replace. */
    async finish() {
      await settle();
      return draftId;
    },
    async discard() {
      await settle();
      if (!draftId) return;
      try {
        await options.remove(draftId);
      } catch (error) {
        closed = false;
        throw error;
      }
      draftId = undefined;
    },
    isClosed: () => closed,
    /** Resumes saving after a send was turned down. */
    reopen() {
      closed = false;
    },
  };
}
