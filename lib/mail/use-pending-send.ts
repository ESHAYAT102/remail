"use client";

import { useEffect, useState } from "react";
import { persistDraft, removeDraft } from "./draft-client.ts";
import type { ComposeInput, SendResult } from "./types";

export const UNDO_WINDOW_MS = 30_000;

export type PendingSendStatus = "queued" | "sending" | "sent" | "failed";

export type PendingSend = {
  id: string;
  input: ComposeInput;
  files: File[];
  queuedAt: number;
  sendAt: number;
  status: PendingSendStatus;
  error?: string;
  /** The message is also in Drafts, so it outlives this page. */
  draftSaved?: boolean;
  /** The last attempt got no clear answer, so it may have been accepted. */
  uncertain?: boolean;
  delivery?: SendResult;
};

export type PendingSendOptions = {
  buildBody: (input: ComposeInput, files: File[]) => FormData | Promise<FormData>;
  endpoint: string;
  onDelivered: (pending: PendingSend, result: SendResult) => void | Promise<void>;
  onFailed?: (pending: PendingSend, error: string) => void;
  /** Keeps a copy in Drafts until the message is delivered. */
  saveDraft?: (input: ComposeInput, files: File[]) => Promise<string>;
  removeDraft?: (draftId: string) => Promise<void>;
};

type SendResponse = {
  ok: boolean;
  status?: number;
  json: () => Promise<unknown>;
};

type PendingSendDependencies = {
  now?: () => number;
  createId?: () => string;
  fetch?: (url: string, init: { method: "POST"; body: FormData }) => Promise<SendResponse>;
  schedule?: (callback: () => void, delay: number) => unknown;
  cancel?: (timer: unknown) => void;
  reportError?: (message: string, error: unknown) => void;
};

export function canDeliverPending(item: PendingSend) {
  return item.status === "queued" || item.status === "failed";
}

export function pendingBelongsToThread(item: PendingSend, threadId: string, messageIds: Set<string>) {
  // A forward leaves the conversation but is undone from where it was written.
  if (item.input.forwardOf) return messageIds.has(item.input.forwardOf);
  return Boolean(
    item.input.inReplyTo &&
      (item.input.threadId === threadId ||
        item.delivery?.threadId === threadId ||
        messageIds.has(item.input.inReplyTo)),
  );
}

export function createPendingSendController(
  initialOptions: PendingSendOptions,
  dependencies: PendingSendDependencies = {},
) {
  let options = initialOptions;
  const queued = new Map<string, PendingSend>();
  const timers = new Map<string, unknown>();
  const drafts = new Map<string, Promise<void>>();
  let attached = true;
  const listeners = new Set<(items: PendingSend[]) => void>();
  const now = dependencies.now ?? Date.now;
  const createId = dependencies.createId ?? (() => crypto.randomUUID());
  const request =
    dependencies.fetch ??
    ((url: string, init: { method: "POST"; body: FormData }) => fetch(url, init));
  const schedule =
    dependencies.schedule ??
    ((callback: () => void, delay: number) => setTimeout(callback, delay));
  const cancel =
    dependencies.cancel ??
    ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const reportError =
    dependencies.reportError ??
    ((message: string, error: unknown) => console.error(message, error));

  const items = () => Array.from(queued.values());

  const notify = () => {
    const next = items();
    for (const listener of listeners) listener(next);
  };

  const clearDeliveryTimer = (id: string) => {
    const timer = timers.get(id);
    if (timer !== undefined) cancel(timer);
    timers.delete(id);
  };

  const forget = (id: string) => {
    clearDeliveryTimer(id);
    drafts.delete(id);
    if (!queued.delete(id)) return;
    notify();
  };

  const update = (id: string, patch: Partial<PendingSend>) => {
    const current = queued.get(id);
    if (!current) return null;
    const next = { ...current, ...patch };
    queued.set(id, next);
    notify();
    return next;
  };

  const keepDraft = (item: PendingSend) => {
    const { saveDraft, removeDraft: remove } = options;
    if (!saveDraft) return;
    const saving = saveDraft({ ...item.input, sendId: item.id }, item.files).then(
      async (draftId) => {
        const current = queued.get(item.id);
        if (current) {
          update(item.id, {
            input: { ...current.input, draftId },
            draftSaved: true,
          });
        } else if (!item.input.draftId) {
          // Undone while saving: the composer never learned about this copy.
          await remove?.(draftId);
        }
      },
    ).catch((error) => {
      reportError("mail/drafts could not keep a copy of a queued message", error);
    }).finally(() => {
      if (drafts.get(item.id) === saving) drafts.delete(item.id);
    });
    drafts.set(item.id, saving);
    return saving;
  };

  const deliver = async (id: string) => {
    const item = queued.get(id);
    if (!item || !canDeliverPending(item)) return false;
    clearDeliveryTimer(id);
    const sending = update(id, { status: "sending", error: undefined });
    if (!sending) return false;

    let response: SendResponse | null = null;
    let requestError = "";
    let attempted = false;
    try {
      // The send deletes its draft, so the draft has to be known first.
      if (options.saveDraft && !sending.draftSaved) {
        await (drafts.get(id) ?? keepDraft(sending));
        if (!queued.get(id)?.draftSaved) {
          throw new Error("Could not save this message for a safe retry. Check your connection and try again.");
        }
      }
      const input = queued.get(id)?.input ?? sending.input;
      const body = await options.buildBody({ ...input, sendId: id }, sending.files);
      attempted = true;
      response = await request(options.endpoint, { method: "POST", body });
    } catch (error) {
      response = null;
      // A lost connection is a TypeError whose wording means nothing to people.
      requestError =
        error instanceof Error && !(error instanceof TypeError) ? error.message : "";
    }

    if (!response?.ok) {
      let payload: { error?: string } | null = null;
      try {
        const value = await response?.json();
        payload = value && typeof value === "object" ? value as { error?: string } : null;
      } catch {
        payload = null;
      }
      const error =
        (payload?.error || requestError) ||
        "Unable to send. Check your connection and try again.";
      const uncertain =
        sending.uncertain ||
        (attempted && (!response || (response.status ?? 400) >= 500));
      const failed = update(id, { status: "failed", error, uncertain });
      if (failed) options.onFailed?.(failed, error);
      return false;
    }

    let payload: Partial<SendResult> | null = null;
    let malformedPayloadReported = false;
    try {
      const value = await response.json();
      payload = value && typeof value === "object" ? value as Partial<SendResult> : null;
    } catch (error) {
      reportError("mail/send returned malformed success metadata", error);
      malformedPayloadReported = true;
    }
    if (
      !malformedPayloadReported &&
      (!payload ||
        typeof payload.id !== "string" ||
        typeof payload.threadId !== "string" ||
        typeof payload.sentAt !== "string")
    ) {
      reportError(
        "mail/send returned incomplete success metadata",
        new Error("The accepted send response is missing delivery identifiers."),
      );
    }

    // A successful POST means the provider accepted the message. Keep the
    // optimistic card instead of offering a retry that could deliver twice.
    const result: SendResult = {
      id: typeof payload?.id === "string" ? payload.id : id,
      threadId:
        typeof payload?.threadId === "string"
          ? payload.threadId
          : sending.input.threadId || payload?.id || id,
      sentAt:
        typeof payload?.sentAt === "string" ? payload.sentAt : new Date(now()).toISOString(),
    };
    const sent = update(id, { status: "sent", delivery: result });
    if (!sent || !attached) return true;
    try {
      await options.onDelivered(sent, result);
    } catch (error) {
      reportError("mail/send could not refresh the delivered message", error);
    }
    return true;
  };

  const queue = (input: ComposeInput, files: File[] = []) => {
    const existing = input.sendId && queued.get(input.sendId);
    if (existing && existing.status !== "failed") return existing;
    const queuedAt = now();
    const message = { ...input };
    delete message.files;
    delete message.attachments;
    delete message.sendId;
    const item: PendingSend = {
      // A message recalled after an unclear failure keeps its id, so sending
      // it again cannot deliver a second copy.
      id: input.sendId ?? createId(),
      input: message,
      files,
      queuedAt,
      sendAt: queuedAt + UNDO_WINDOW_MS,
      status: "queued",
      draftSaved: Boolean(input.draftVersion),
      uncertain: Boolean(input.sendId),
    };
    queued.set(item.id, item);
    notify();
    timers.set(
      item.id,
      schedule(() => void deliver(item.id), UNDO_WINDOW_MS),
    );
    if (!item.draftSaved) keepDraft(item);
    return item;
  };

  const undo = (id: string) => {
    const item = queued.get(id);
    if (!item || item.status === "sending" || item.status === "sent") return null;
    forget(id);
    return {
      ...item,
      input: {
        ...item.input,
        files: item.files,
        ...(item.uncertain ? { sendId: id } : {}),
      },
    };
  };

  const sendNow = (id: string) => {
    const item = queued.get(id);
    if (!item || !canDeliverPending(item)) return false;
    void deliver(id);
    return true;
  };

  /**
   * Last chance as the page goes away. A beacon can only carry a small body,
   * so anything it cannot take stays queued here and saved in Drafts.
   */
  const flush = (sendBeacon: (url: string, body: FormData) => boolean) => {
    for (const item of items()) {
      if (item.status !== "queued" ||
          (item.files.length > 0 && !item.input.draftVersion) ||
          (options.saveDraft && !item.draftSaved)) continue;
      try {
        const body = options.buildBody({ ...item.input, sendId: item.id }, item.files);
        if (body instanceof FormData && sendBeacon(options.endpoint, body)) {
          forget(item.id);
        }
      } catch (error) {
        reportError("Unable to hand off queued message", error);
      }
    }
  };

  /** True while closing the page could leave a message undelivered. */
  const hasUnsent = () =>
    items().some(
      (item) =>
        item.status === "queued" ||
        item.status === "sending" ||
        (item.status === "failed" && !item.draftSaved),
    );

  /**
   * The mail screen is going away but the page is not, for example when
   * Settings opens. Send now: nothing here would be left to undo or retry.
   */
  const detach = () => {
    attached = false;
    for (const item of items()) {
      if (item.status === "queued") void deliver(item.id);
    }
  };

  const attach = () => {
    attached = true;
  };

  return {
    attach,
    deliver,
    detach,
    flush,
    forget,
    getPending: items,
    hasUnsent,
    queue,
    sendNow,
    setOptions(next: PendingSendOptions) {
      options = next;
    },
    subscribe(listener: (items: PendingSend[]) => void) {
      listeners.add(listener);
      listener(items());
      return () => {
        listeners.delete(listener);
      };
    },
    undo,
  };
}

/** Drafts live beside the send endpoint, for the same account. */
function withDrafts(options: PendingSendOptions): PendingSendOptions {
  const account =
    new URL(options.endpoint, "http://localhost").searchParams.get("account") ?? "";
  return {
    saveDraft: (input, files) => persistDraft(account, input, files),
    removeDraft: (draftId) => removeDraft(account, draftId),
    ...options,
  };
}

/**
 * Holds a message for {@link UNDO_WINDOW_MS} so it can be recalled, then posts it.
 * A hold that only lives in this tab would drop the message when the tab closes,
 * so each one is also kept in Drafts until the server accepts it.
 */
export function usePendingSend(options: PendingSendOptions) {
  const [controller] = useState(() =>
    createPendingSendController(withDrafts(options)),
  );
  const [pending, setPending] = useState<PendingSend[]>(() => controller.getPending());

  useEffect(() => {
    controller.setOptions(withDrafts(options));
  }, [controller, options]);

  useEffect(() => controller.subscribe(setPending), [controller]);

  useEffect(() => {
    controller.attach();
    const warn = (event: BeforeUnloadEvent) => {
      if (controller.hasUnsent()) event.preventDefault();
    };
    const flush = () => {
      controller.flush((url, body) => navigator.sendBeacon(url, body));
    };
    window.addEventListener("beforeunload", warn);
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("pagehide", flush);
      controller.detach();
    };
  }, [controller]);

  return {
    pending,
    queue: controller.queue,
    undo: controller.undo,
    sendNow: controller.sendNow,
    settle: controller.forget,
  };
}
