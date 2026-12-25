export type MailCheckProgress = {
  phase: "idle" | "checking" | "stopping" | "stopped" | "complete" | "error";
  checked: number;
  imported: number;
  error?: string;
};

export const initialProgress: MailCheckProgress = {
  phase: "idle",
  checked: 0,
  imported: 0,
};

/** Keep the checkpoint in this page only, for the current signed-in account. */
export function createMailCheck(
  publish: (progress: MailCheckProgress) => void,
  request = fetch,
) {
  let progress = initialProgress;
  let cursor: string | undefined;
  const seen = new Set<string>();
  let active: AbortController | undefined;

  function update(phase: MailCheckProgress["phase"], error?: string) {
    progress = { ...progress, phase, error };
    publish(progress);
  }

  async function run() {
    if (active) return false;
    if (!cursor) {
      progress = initialProgress;
      seen.clear();
    }
    const controller = new AbortController();
    active = controller;
    update("checking");
    try {
      while (!controller.signal.aborted) {
        const response = await request("/api/mail/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cursor }),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]),
        });
        if (controller.signal.aborted) return false;
        if (!response.ok) {
          // Provider errors may include sensitive details. Only show local copy.
          update("error", response.status === 401
            ? "Sign in again to check for missing mail."
            : response.status === 429
              ? "Too many requests. Wait a minute and try again."
              : "Check your Resend connection and try again.");
          return false;
        }
        const batch = await response.json();
        if (controller.signal.aborted) return false;
        if (
          !Number.isSafeInteger(batch?.checked) || batch.checked < 0 ||
          !Number.isSafeInteger(batch?.imported) || batch.imported < 0 ||
          typeof batch.more !== "boolean"
        ) {
          update("error", "Incomplete response. Try checking again.");
          return false;
        }
        progress = {
          ...progress,
          checked: progress.checked + batch.checked,
          imported: progress.imported + batch.imported,
        };
        if (!batch.more) {
          cursor = undefined;
          seen.clear();
          update("complete");
          return true;
        }
        if (
          typeof batch.cursor !== "string" ||
          !batch.cursor.trim() ||
          seen.has(batch.cursor)
        ) {
          cursor = undefined;
          update("error", "The check couldn’t advance. Start a new check.");
          return false;
        }
        cursor = batch.cursor;
        seen.add(batch.cursor);
        // Let a pending batch finish so Stop never discards its import counts.
        if (progress.phase === "stopping") {
          update("stopped");
          return false;
        }
        update("checking");
      }
    } catch {
      if (!controller.signal.aborted) {
        update("error", "Check your network connection and try again.");
      }
    } finally {
      if (active === controller) active = undefined;
    }
    return false;
  }

  return {
    run,
    stop() {
      if (active) update("stopping");
    },
    cancel() {
      if (!active) return;
      active.abort();
      active = undefined;
      update("stopped");
    },
    reset() {
      if (active) return;
      seen.clear();
      cursor = undefined;
      progress = initialProgress;
      publish(progress);
    },
  };
}
