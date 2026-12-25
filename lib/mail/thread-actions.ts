import { canMoveThread, canMoveToInbox } from "./routes.ts";
import type { ThreadBulkAction, ThreadBulkActionResult } from "./thread-selection.ts";
import {
  actionDestination,
  activityAtAction,
  applyRecentChangesToThread,
  hasNewerActivity,
  moveAction,
  saveThreadAction,
  threadFolder,
} from "./thread-state.ts";
import type { Thread } from "./types";

export type ThreadActionRequest = {
  accountId: string;
  /** The view the action was taken in. */
  view: string;
  threads: Thread[];
  action: ThreadBulkAction;
  /** Display name of a folder or collection. */
  folderName: (folder: string) => string;
  /** Extra sentence for the notice. */
  note?: string;
  /** Automatic changes roll back without a message. */
  silent?: boolean;
  /** Runs as soon as Undo is chosen, before the server confirms it. */
  onUndo?: () => void;
};

export type ThreadNotice = {
  /** Changes with every notice, so that a repeated message is announced. */
  id: number;
  /** Kept after dismissal so the live region can announce an undo. */
  message: string;
  visible: boolean;
  canUndo: boolean;
  busy: boolean;
};

export type ThreadActionState = {
  notice: ThreadNotice;
  error: string | null;
};

type Failure = {
  kind: "archive" | "move" | "update" | "undo" | "deleteDraft";
  threads: ReadonlyArray<{ subject?: string }>;
  retry: () => Promise<unknown>;
};

type Moved = {
  thread: Thread;
  seen: ReturnType<typeof activityAtAction>;
  source: { folder: string };
  saved: Promise<"saved" | "failed" | "skipped">;
  isLatest: () => boolean;
};

type Dependencies = {
  save?: typeof saveThreadAction;
  /** Runs after saves finish, whether or not they worked. */
  onSettled: () => void;
};

const NO_NOTICE: ThreadNotice = {
  id: 0,
  message: "",
  visible: false,
  canUndo: false,
  busy: false,
};

function shorten(text: string) {
  return text.length > 40 ? `${text.slice(0, 39).trimEnd()}…` : text;
}

/** Names a single conversation, because another one can be open by now. */
function failureMessage(failures: Failure[]) {
  const threads = failures.flatMap((failure) => failure.threads);
  const count = threads.length;
  const kinds = new Set(failures.map((failure) => failure.kind));
  const kind = kinds.size === 1 ? failures[0].kind : "update";
  const one = count === 1;
  const subject = threads[0]?.subject;
  const name = subject ? `“${shorten(subject)}”` : "the conversation";
  const problem = {
    archive: one
      ? `Unable to archive ${name}.`
      : `Unable to archive ${count} conversations.`,
    move: one
      ? `Unable to move ${name}.`
      : `Unable to move ${count} conversations.`,
    update: one
      ? `Unable to update ${name}.`
      : `Unable to update ${count} conversations.`,
    undo: one
      ? `Unable to move ${name} back.`
      : `Unable to move ${count} conversations back.`,
    deleteDraft: one ? "Unable to delete the draft." : `Unable to delete ${count} drafts.`,
  }[kind];
  return `${problem} Check your connection and try again.`;
}

function movedMessage(count: number, destination: string, name: string) {
  if (destination === "archived") {
    return count === 1 ? "Conversation archived." : `${count} conversations archived.`;
  }
  return count === 1
    ? `Conversation moved to ${name}.`
    : `${count} conversations moved to ${name}.`;
}

function undoneMessage(moved: number, kept: number) {
  const restored =
    moved === 1 ? "Conversation moved back." : `${moved} conversations moved back.`;
  if (kept === 0) return restored;
  const replied =
    kept === 1
      ? "1 conversation has a new reply and was left in place."
      : `${kept} conversations have new replies and were left in place.`;
  return moved === 0 ? replied : `${restored} ${replied}`;
}

/** Runs thread actions, offers Undo for moves and reports failed saves. */
export function createThreadActions({
  save = saveThreadAction,
  onSettled,
}: Dependencies) {
  let state: ThreadActionState = { notice: NO_NOTICE, error: null };
  let failures: Failure[] = [];
  let notices = 0;
  const intents = new Map<string, object>();
  let latest: {
    request: ThreadActionRequest;
    moved: Moved[];
    undoing: boolean;
  } | null = null;
  const listeners = new Set<() => void>();

  const trackIntent = (accountId: string, threadId: string, action: ThreadBulkAction) => {
    const field = actionDestination(action) ? "folder"
      : action.type === "collection" ? `label:${action.collectionId}` : action.type;
    const key = JSON.stringify([accountId, threadId, field]);
    const intent = {};
    intents.delete(key);
    intents.set(key, intent);
    if (intents.size > 3000) intents.delete(intents.keys().next().value!);
    return () => intents.get(key) === intent;
  };

  const update = (patch: Partial<ThreadActionState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };

  const fail = (failure: Failure) => {
    failures = [...failures, failure];
    update({ error: failureMessage(failures) });
  };

  const run = async (
    request: ThreadActionRequest,
  ): Promise<ThreadBulkActionResult> => {
    const { accountId, view, action } = request;
    const destination = actionDestination(action);
    // Views that mix folders can include threads that are already there, or
    // that were never in Inbox.
    const canMove = (from: string) =>
      from !== destination &&
      canMoveThread(from) &&
      (destination !== "inbox" || canMoveToInbox(from));
    const threads = request.threads.map((thread) =>
      applyRecentChangesToThread(accountId, thread),
    ).filter((thread) =>
      destination
        ? canMove(threadFolder(view, thread))
        : action.type === "unread"
          ? thread.unread !== action.unread
          : action.type === "starred"
            ? Boolean(thread.favorite) !== action.starred
            : true,
    );
    const total = request.threads.length;
    if (threads.length === 0) return { total, failed: 0 };

    const moved = threads.map((thread) => {
      const source = { folder: threadFolder(view, thread) };
      const seen = activityAtAction(accountId, thread);
      return {
        thread,
        seen,
        source,
        isLatest: trackIntent(accountId, thread.id, action),
        saved: save(accountId, view, thread, action, undefined, {
          canSend: destination ? () => !hasNewerActivity(accountId, seen) : undefined,
          onSend: (folder) => { source.folder = folder; },
        }).then(
          (saved) => saved ? "saved" as const : "skipped" as const,
          () => "failed" as const,
        ),
      };
    });

    const operation = { request, moved, undoing: false };
    if (destination) {
      latest = operation;
      notices += 1;
      const message = movedMessage(
        moved.length,
        destination,
        request.folderName(destination),
      );
      update({
        notice: {
          id: notices,
          message: request.note ? `${message} ${request.note}` : message,
          visible: true,
          canUndo: moved.some((item) => moveAction(item.source.folder)),
          busy: false,
        },
      });
    }

    const outcomes = await Promise.all(moved.map((item) => item.saved));
    const failed = moved.filter((_, index) => outcomes[index] === "failed");
    const skipped = outcomes.filter((outcome) => outcome === "skipped").length;
    if (destination && latest === operation && !operation.undoing && (failed.length || skipped)) {
      const saved = moved.filter((_, index) => outcomes[index] === "saved");
      latest = saved.length > 0 ? { ...operation, moved: saved } : null;
      const message = [
        saved.length ? movedMessage(saved.length, destination, request.folderName(destination)) : "",
        skipped ? undoneMessage(0, skipped) : "",
      ].filter(Boolean).join(" ");
      update({
        notice: {
          ...state.notice,
          message,
          visible: Boolean(message),
          canUndo: saved.some((item) => moveAction(item.source.folder)),
        },
      });
    }
    if (failed.length > 0 && !operation.undoing) {
      if (!request.silent) {
        fail({
          kind: action.type === "archive" ? "archive" : destination ? "move" : "update",
          threads: failed.map((item) => item.thread),
          retry: () =>
            run({
              ...request,
              threads: failed
                .filter((item) => item.isLatest() && !hasNewerActivity(accountId, item.seen))
                .map((item) => item.thread),
            }),
        });
      }
    }
    onSettled();
    return { total, failed: failed.length };
  };

  const restore = async (request: ThreadActionRequest, moved: Moved[]) => {
    const destination = actionDestination(request.action) as string;
    let kept = 0;
    const attempts = moved.flatMap((item) => {
      const back = moveAction(item.source.folder);
      if (!back || !item.isLatest()) return [];
      // A reply already brought the thread back to Inbox. Moving it to its old
      // folder would hide the reply.
      if (hasNewerActivity(request.accountId, item.seen)) {
        kept += 1;
        return [];
      }
      const isLatest = trackIntent(request.accountId, item.thread.id, back);
      let sent = false;
      // Queue the inverse immediately, but don't send it if the original move
      // failed or a reply arrived while it was waiting.
      return [
        {
          item: { ...item, isLatest },
          saved: save(
            request.accountId,
            destination,
            { ...item.thread, folder: destination },
            back,
            undefined,
            {
              resolveUndo: async () => {
                const outcome = await item.saved;
                if (outcome === "failed") return null;
                if (hasNewerActivity(request.accountId, item.seen)) {
                  kept += 1;
                  return null;
                }
                if (outcome === "skipped") return null;
                const inverse = moveAction(item.source.folder);
                sent = Boolean(inverse);
                return inverse;
              },
            },
          ).then(
            () => sent ? "restored" as const : "skipped" as const,
            () => false,
          ),
        },
      ];
    });
    const results = await Promise.all(attempts.map((attempt) => attempt.saved));
    const failed = attempts.filter((_, index) => results[index] === false);
    const restored = results.filter((result) => result === "restored").length;
    if (failed.length > 0) {
      fail({
        kind: "undo",
        threads: failed.map((attempt) => attempt.item.thread),
        retry: async () => {
          const message = await restore(
            request,
            failed.map((attempt) => attempt.item),
          );
          if (!state.notice.visible) {
            notices += 1;
            update({ notice: { ...NO_NOTICE, id: notices, message } });
          }
        },
      });
    }
    onSettled();
    return restored + kept > 0 ? undoneMessage(restored, kept) : "";
  };

  return {
    run,
    fail,
    async undo() {
      const operation = latest;
      if (!operation || !state.notice.canUndo || state.notice.busy) return;
      operation.undoing = true;
      update({ notice: { ...state.notice, busy: true } });
      operation.request.onUndo?.();
      const message = await restore(operation.request, operation.moved);
      // A newer action has its own notice by now.
      if (latest !== operation) return;
      latest = null;
      notices += 1;
      update({ notice: { ...NO_NOTICE, id: notices, message } });
    },
    async retry() {
      const retries = failures;
      failures = [];
      update({ error: null });
      await Promise.all(retries.map((failure) => failure.retry()));
    },
    dismissNotice() {
      latest = null;
      update({ notice: NO_NOTICE });
    },
    dismissError() {
      failures = [];
      update({ error: null });
    },
    canUndo: () => state.notice.canUndo && !state.notice.busy,
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
