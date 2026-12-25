"use client";

import { useEffect, useRef, useState } from "react";
import { persistDraft, removeDraft } from "./draft-client";
import {
  createDraftSaver,
  draftFingerprint,
  type DraftStatus,
} from "./draft-saver";
import type { ComposeInput } from "./types";

const AUTOSAVE_MS = 900;
/** Every save carries the files again, so large ones wait for a real pause. */
const AUTOSAVE_LARGE_MS = 8_000;
const LARGE_BYTES = 3 * 1024 * 1024;
const RETRY_MS = 10_000;
const RETRY_LARGE_MS = 60_000;

/**
 * Keeps a composer's content in Drafts while it is written, and once more if
 * the composer closes with changes that were not saved yet.
 */
export function useDraftAutosave({
  accountId,
  demoMode = false,
  input,
  files,
  enabled,
  active = true,
  alreadySaved,
}: {
  accountId: string;
  demoMode?: boolean;
  input: ComposeInput;
  files: File[];
  /** False while there is nothing written that is worth keeping. */
  enabled: boolean;
  /** A hidden standalone composer can receive another composer's draft. */
  active?: boolean;
  /** The first content came from Drafts, so it needs no save of its own. */
  alreadySaved: boolean;
}) {
  const fingerprint = draftFingerprint(input, files);
  const [draftId, setDraftId] = useState(input.draftId);
  const [savedFingerprint, setSavedFingerprint] = useState(
    alreadySaved ? fingerprint : "",
  );
  const [status, setStatus] = useState<DraftStatus>("");
  const [saver] = useState(() =>
    createDraftSaver({
      draftId: input.draftId,
      save: (next, nextFiles) => persistDraft(accountId, next, nextFiles, demoMode),
      remove: (id) => removeDraft(accountId, id),
      onStatus: setStatus,
      onSaved: (saved, id) => {
        setSavedFingerprint(saved);
        setDraftId(id);
      },
    }),
  );
  // If an edit is reverted during a save, that save can still overwrite the
  // original. A close must queue the reversion even if it looks unchanged.
  const unsaved = active && (
    status === "saving" || status === "error" ||
    ((enabled || draftId !== undefined) && fingerprint !== savedFingerprint)
  );

  const latest = useRef({ input, files, unsaved });
  useEffect(() => {
    latest.current = { input, files, unsaved };
  });

  useEffect(() => {
    // Edits made during a save are picked up when its status changes.
    if (!unsaved || status === "saving") return;
    const large = files.reduce((sum, file) => sum + file.size, 0) > LARGE_BYTES;
    const failed = status === "error";
    const timer = window.setTimeout(
      () => {
        const current = latest.current;
        // The status line reports a failed save.
        void saver.save(current.input, current.files).catch(() => undefined);
      },
      large
        ? failed ? RETRY_LARGE_MS : AUTOSAVE_LARGE_MS
        : failed ? RETRY_MS : AUTOSAVE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [files, fingerprint, saver, status, unsaved]);

  useEffect(() => {
    if (!active) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (latest.current.unsaved || saver.isClosed()) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      const current = latest.current;
      if (current.unsaved) {
        void saver.save(current.input, current.files).catch(() => undefined);
      }
    };
  }, [active, saver]);

  return {
    /** "saved" only while it is true of what is on screen. */
    status: status === "saved" && unsaved ? "" : status,
    hasDraft: draftId !== undefined || status === "saving",
    saveNow: () => (unsaved ? saver.save(input, files) : Promise.resolve()),
    finish: saver.finish,
    discard: saver.discard,
    reopen: saver.reopen,
  };
}
