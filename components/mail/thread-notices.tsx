"use client";

import * as stylex from "@stylexjs/stylex";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Icons } from "@/components/ui/icons";
import type { ThreadActionState } from "@/lib/mail/thread-actions";
import { colors, elevation, fonts, radius, space } from "@/theme/tokens.stylex";

const enter = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(8px)" },
  to: { opacity: 1, transform: "none" },
});

const styles = stylex.create({
  /* Below dialogs, menus and previews, so it never covers their controls. */
  stack: {
    position: "absolute",
    insetInline: 0,
    bottom: 0,
    zIndex: 20,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space[2],
    paddingInline: space[3],
    paddingBlockEnd: `max(${space[3]}, env(safe-area-inset-bottom))`,
    pointerEvents: "none",
  },
  card: {
    display: "flex",
    alignItems: "center",
    gap: space[1],
    maxWidth: "min(480px, 100%)",
    paddingBlock: space[1],
    paddingInlineStart: space[4],
    paddingInlineEnd: space[1],
    borderRadius: radius.xl,
    boxShadow: elevation.overlay,
    backgroundColor: colors.surface,
    backgroundImage: colors.raised,
    fontSize: fonts.uiSize,
    lineHeight: fonts.uiLine,
    color: colors.text,
    pointerEvents: "auto",
    "@media (prefers-reduced-motion: no-preference)": {
      animationName: enter,
      animationDuration: "150ms",
      animationTimingFunction: "ease-out",
    },
  },
  message: {
    minWidth: 0,
    marginInlineEnd: space[2],
    overflowWrap: "anywhere",
    textWrap: "pretty",
  },
  error: { color: colors.danger },
  action: { flexShrink: 0 },
});

/**
 * The result of the last archive or move, and any change that failed. Both stay
 * until they are dismissed or replaced. The live regions stay mounted, because
 * text in a region that appears together with it is often not announced.
 */
export function ThreadNotices({
  state: { notice, error },
  undoShortcut,
  onUndo,
  onRetry,
  onDismissNotice,
  onDismissError,
}: {
  state: ThreadActionState;
  undoShortcut?: string;
  onUndo: () => void;
  onRetry: () => void;
  onDismissNotice: () => void;
  onDismissError: () => void;
}) {
  const card = stylex.props(styles.card);
  const action = stylex.props(styles.action);
  return (
    <div {...stylex.props(styles.stack)}>
      <div
        className={error ? card.className : "sr-only"}
        style={error ? card.style : undefined}
      >
        <div role="alert" {...stylex.props(styles.message, styles.error)}>
          {error}
        </div>
        {error ? (
          <>
            <Button
              type="button"
              variant="ghost"
              className={action.className}
              onClick={onRetry}
            >
              Try again
            </Button>
            <IconButton
              type="button"
              aria-label="Dismiss error"
              onClick={onDismissError}
            >
              <Icons.close size={14} />
            </IconButton>
          </>
        ) : null}
      </div>
      <div
        className={notice.visible ? card.className : "sr-only"}
        style={notice.visible ? card.style : undefined}
      >
        <div role="status" {...stylex.props(styles.message)}>
          <span key={notice.id}>{notice.message}</span>
        </div>
        {notice.visible ? (
          <>
            {notice.canUndo ? (
              <Button
                type="button"
                variant="ghost"
                className={action.className}
                title={undoShortcut ? `Undo (${undoShortcut})` : undefined}
                aria-disabled={notice.busy || undefined}
                onClick={onUndo}
              >
                {notice.busy ? "Undoing…" : "Undo"}
              </Button>
            ) : null}
            <IconButton
              type="button"
              aria-label="Dismiss message"
              onClick={onDismissNotice}
            >
              <Icons.close size={14} />
            </IconButton>
          </>
        ) : null}
      </div>
    </div>
  );
}
