"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Button } from "@/components/ui/button";
import { Icons } from "@/components/ui/icons";
import { useMailShell } from "@/components/shell/app-shell";
import { CompactComposer } from "@/components/shell/compact-composer";
import { isOwnAddress, ownAddressList } from "@/lib/mail/identity";
import { draftFromMessage, type ReplyMode } from "@/lib/mail/reply";
import { colors, elevation, fonts, radius, space } from "@/theme/tokens.stylex";
import { formatDay } from "@/lib/format";
import { messageSpacing } from "@/lib/mail/message-grouping";
import type { ComposeInput, Message, ThreadDetail } from "@/lib/mail/types";
import { MessageCard } from "./message-card";
import { PendingSendCard } from "./pending-send";
import type { PendingSend } from "@/lib/mail/use-pending-send";
import { pendingBelongsToThread } from "@/lib/mail/use-pending-send";
import type { ThemePreference } from "@/lib/preferences";

const styles = stylex.create({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: 0,
    maxWidth: 720,
    width: "100%",
    marginInline: "auto",
  },
  turn: {
    display: "flex",
    flexDirection: "column",
    gap: 0,
    width: "100%",
    marginBlockStart: space[4],
  },
  turnFirst: {
    marginBlockStart: 0,
  },
  turnCompact: {
    marginBlockStart: space[2],
  },
  turnSeparated: {
    marginBlockStart: space[6],
  },
  /* A date heading rather than a rule: it breaks the thread into sittings the
     way a chat log does, and gives the thread real headings to navigate by. */
  day: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    paddingBlockEnd: space[3],
    margin: 0,
  },
  dayLabel: {
    fontSize: fonts.captionSize,
    lineHeight: fonts.captionLine,
    fontWeight: 500,
    color: colors.textFaint,
  },
  reply: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space[2],
    width: "100%",
    marginBlockStart: space[6],
  },
  pending: {
    marginBlockStart: space[2],
  },
  pendingSeparated: {
    marginBlockStart: space[6],
  },
  actions: {
    display: "inline-flex",
    alignItems: "center",
    gap: 2,
    padding: 4,
    borderRadius: radius.lg,
    borderWidth: 0,
    backgroundColor: colors.surfaceActive,
    backgroundImage: colors.raised,
    boxShadow: elevation.lift,
  },
  actionOn: {
    backgroundColor: colors.surfaceActive,
    color: colors.text,
  },
});

export type { ReplyMode };

const actionLabel: Record<ReplyMode, string> = {
  reply: "Reply",
  replyAll: "Reply all",
  forward: "Forward",
};

export function ThreadView({
  accountId,
  detail,
  userEmail,
  ownEmails: knownEmails,
  senderEmail,
  userName,
  sending,
  pending,
  onUndo,
  onSendNow,
  onSettled,
  recalled,
  recalledFiles,
  mode,
  animateComposerEntrance,
  onMode,
  onSend,
  loadRemoteImages,
  includeRemailFooter,
  theme,
}: {
  accountId: string;
  detail: ThreadDetail;
  userEmail: string;
  ownEmails: readonly string[];
  senderEmail: string;
  userName: string;
  sending: boolean;
  pending: PendingSend[];
  onUndo: (id: string) => void;
  onSendNow: (id: string) => void;
  onSettled: (id: string) => void;
  recalled: ComposeInput | null;
  recalledFiles?: File[];
  mode: ReplyMode | null;
  animateComposerEntrance: boolean;
  onMode: (mode: ReplyMode | null) => void;
  onSend: (input: ComposeInput, files?: File[]) => Promise<string | null>;
  loadRemoteImages: boolean;
  includeRemailFooter: boolean;
  theme: ThemePreference;
}) {
  const { demoMode, domain } = useMailShell();
  const last = detail.messages[detail.messages.length - 1];
  const ownEmails = useMemo(
    () => ownAddressList(...knownEmails, senderEmail),
    [knownEmails, senderEmail],
  );
  // Mail for a verified domain is delivered here, whatever the local part.
  const ownDomains = domain?.status === "ok" ? [domain.name] : [];
  // The composer answers the message it was opened on, even after newer mail
  // joins the conversation.
  const [target, setTarget] = useState<{ threadId: string; message: Message } | null>(null);
  if (!mode && target) setTarget(null);
  if (mode && last && target?.threadId !== detail.id) {
    setTarget({ threadId: detail.id, message: last });
  }
  const answering =
    target?.threadId === detail.id ? target.message : last;
  const rootRef = useRef<HTMLDivElement>(null);
  const replyRef = useRef<HTMLDivElement>(null);
  const messageIds = useMemo(
    () => new Set(detail.messages.map((message) => message.id)),
    [detail.messages],
  );
  const recalledReply =
    recalled?.inReplyTo && messageIds.has(recalled.inReplyTo) ? recalled : null;
  const threadPending = useMemo(
    () =>
      pending.filter((item) =>
        pendingBelongsToThread(item, detail.id, messageIds),
      ),
    [detail.id, messageIds, pending],
  );

  useEffect(() => {
    for (const item of threadPending) {
      if (
        item.status === "sent" &&
        item.delivery?.id &&
        messageIds.has(item.delivery.id)
      ) {
        onSettled(item.id);
      }
    }
  }, [messageIds, onSettled, threadPending]);

  useEffect(() => {
    if (!mode) return;
    const frame = window.requestAnimationFrame(() => {
      const scroller = rootRef.current?.parentElement;
      scroller?.scrollTo({ top: scroller.scrollHeight, behavior: "auto" });
      replyRef.current
        ?.querySelector<HTMLElement>('[contenteditable="true"]')
        ?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [mode]);

  useEffect(() => {
    const navigateMessages = (event: KeyboardEvent) => {
      if (
        (event.key !== "ArrowDown" && event.key !== "ArrowUp") ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        isTyping(event)
      ) {
        return;
      }

      const root = rootRef.current;
      const scroller = root?.parentElement;
      const messages = root
        ? Array.from(root.querySelectorAll<HTMLElement>("[data-thread-message]"))
        : [];
      if (!scroller || messages.length === 0) return;

      const viewport = scroller.getBoundingClientRect();
      const top = viewport.top;
      const bottom = viewport.bottom;
      const tolerance = 2;
      const currentIndex = messages.findIndex(
        (message) => message.getBoundingClientRect().bottom > top + tolerance,
      );
      if (currentIndex < 0) return;

      const current = messages[currentIndex];
      const currentRect = current.getBoundingClientRect();
      const oversized = currentRect.height > scroller.clientHeight;
      const page = Math.max(1, scroller.clientHeight - 48);

      event.preventDefault();
      if (event.key === "ArrowDown") {
        if (oversized && currentRect.bottom > bottom + tolerance) {
          scroller.scrollBy({
            top: Math.min(page, currentRect.bottom - bottom),
            behavior: "auto",
          });
          return;
        }
        const next =
          currentRect.top > top + tolerance
            ? current
            : messages[currentIndex + 1];
        if (next) scrollMessageToTop(scroller, next);
        return;
      }

      if (oversized && currentRect.top < top - tolerance) {
        scroller.scrollBy({
          top: -Math.min(page, top - currentRect.top),
          behavior: "auto",
        });
        return;
      }
      const previous =
        currentRect.top < top - tolerance
          ? current
          : messages[currentIndex - 1];
      if (previous) scrollMessageToTop(scroller, previous);
    };

    window.addEventListener("keydown", navigateMessages);
    return () => window.removeEventListener("keydown", navigateMessages);
  }, [detail.messages]);

  return (
    <div ref={rootRef} {...stylex.props(styles.root)}>
      {detail.messages.map((message, index) => {
        const previous = detail.messages[index - 1];
        const day = formatDay(message.date);
        const newDay = !previous || formatDay(previous.date) !== day;
        const spacing = messageSpacing(previous, message);
        return (
          <div
            key={message.id}
            data-thread-message=""
            {...stylex.props(
              styles.turn,
              !previous && styles.turnFirst,
              spacing === "compact" && styles.turnCompact,
              spacing === "separated" && styles.turnSeparated,
            )}
          >
            {newDay ? (
              <h2 {...stylex.props(styles.day)}>
                <span {...stylex.props(styles.dayLabel)}>{day}</span>
              </h2>
            ) : null}
            <MessageCard
              accountId={accountId}
              message={message}
              ownEmails={
                message.sentByUser
                  ? ownAddressList(...ownEmails, message.from.email)
                  : ownEmails
              }
              loadRemoteImages={loadRemoteImages}
              theme={theme}
            />
          </div>
        );
      })}
      {threadPending
        .filter(
          (item) =>
            !(
              item.status === "sent" &&
              item.delivery?.id &&
              messageIds.has(item.delivery.id)
            ),
        )
        .map((item, index) => (
          <div
            key={item.id}
            {...stylex.props(
              styles.pending,
              index === 0 &&
                !isOwnAddress(last?.from.email, ownEmails) &&
                styles.pendingSeparated,
            )}
          >
            <PendingSendCard
              pending={item}
              from={item.input.from ?? userEmail}
              fromName={userName}
              onUndo={() => onUndo(item.id)}
              onSendNow={() => onSendNow(item.id)}
              theme={theme}
            />
          </div>
        ))}
      {last ? (
        <div ref={replyRef} {...stylex.props(styles.reply)}>
          <div {...stylex.props(styles.actions)}>
            <Button
              type="button"
              variant="ghost"
              aria-pressed={mode === "reply"}
              className={mode === "reply" ? stylex.props(styles.actionOn).className : undefined}
              style={mode === "reply" ? stylex.props(styles.actionOn).style : undefined}
              onClick={() => onMode(mode === "reply" ? null : "reply")}
            >
              <Icons.reply size={15} />
              Reply
            </Button>
            <Button
              type="button"
              variant="ghost"
              aria-pressed={mode === "replyAll"}
              className={
                mode === "replyAll" ? stylex.props(styles.actionOn).className : undefined
              }
              style={mode === "replyAll" ? stylex.props(styles.actionOn).style : undefined}
              onClick={() => onMode(mode === "replyAll" ? null : "replyAll")}
            >
              <Icons.replyAll size={15} />
              Reply all
            </Button>
            <Button
              type="button"
              variant="ghost"
              aria-pressed={mode === "forward"}
              className={
                mode === "forward" ? stylex.props(styles.actionOn).className : undefined
              }
              style={mode === "forward" ? stylex.props(styles.actionOn).style : undefined}
              onClick={() => onMode(mode === "forward" ? null : "forward")}
            >
              <Icons.forward size={15} />
              Forward
            </Button>
          </div>
          {mode && answering ? (
            <CompactComposer
              key={`${answering.id}-${recalledReply ? "recalled" : "new"}`}
              accountId={accountId}
              demoMode={demoMode}
              mode={mode}
              heading={actionLabel[mode]}
              original={answering}
              initial={
                recalledReply
                  ? { ...recalledReply, from: recalledReply.from ?? senderEmail }
                  : draftFromMessage(
                      mode,
                      answering,
                      { ownEmails, ownDomains, defaultFrom: senderEmail },
                      includeRemailFooter,
                    )
              }
              sending={sending}
              recalledFiles={recalledFiles}
              animateEntrance={animateComposerEntrance}
              onSend={onSend}
              onClose={() => onMode(null)}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function scrollMessageToTop(scroller: HTMLElement, message: HTMLElement) {
  const viewport = scroller.getBoundingClientRect();
  const messageRect = message.getBoundingClientRect();
  scroller.scrollBy({
    top: messageRect.top - viewport.top,
    behavior: "auto",
  });
}

function isTyping(event: KeyboardEvent) {
  const target = event.target;
  return (
    target instanceof HTMLElement &&
    (target.matches("input, textarea, select") || target.isContentEditable)
  );
}
