"use client";

import { useEffect, useRef, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Icons } from "@/components/ui/icons";
import {
  RichTextComposer,
  RichTextEditor,
  RichTextToolbar,
} from "@/components/mail/rich-text-editor";
import { SenderField } from "@/components/mail/sender-alias-input";
import { AddressField } from "@/components/mail/address-field";
import { joinAddresses, recipientError, splitAddresses } from "@/lib/mail/addresses";
import { attachmentError } from "@/lib/mail/attachment-limits";
import { isSendableFrom } from "@/lib/mail/sender-aliases";
import { useDraftAutosave } from "@/lib/mail/use-draft-autosave";
import { editDraftFields } from "@/lib/mail/draft-saver";
import type { ReplyMode } from "@/lib/mail/reply";
import type { DraftStatus } from "@/lib/mail/draft-saver";
import { colors, elevation, fonts, radius, space } from "@/theme/tokens.stylex";
import { useFileDrop } from "./use-file-drop";
import type { ComposeInput } from "@/lib/mail/types";

const styles = stylex.create({
  card: {
    display: "flex",
    flexDirection: "column",
    gap: space[2],
    width: "100%",
    padding: space[3],
    borderRadius: radius["2xl"],
    borderWidth: 0,
    boxShadow: elevation.control,
    backgroundColor: colors.surface,
    "@media (prefers-reduced-motion: no-preference)": {
      transitionProperty: "opacity, transform",
      transitionDuration: "150ms",
      transitionTimingFunction: "ease-out",
    },
  },
  cardEnter: {
    opacity: 0,
    transform: "translateY(8px)",
  },
  cardIn: {
    opacity: 1,
    transform: "translateY(0)",
  },
  dropOverlay: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    position: "absolute",
    inset: 0,
    borderRadius: radius["2xl"],
    backgroundColor: "oklch(0 0 0 / 0.08)",
    backdropFilter: "blur(12px)",
    WebkitBackdropFilter: "blur(12px)",
    border: `2px dashed ${colors.accent}`,
    pointerEvents: "none",
    zIndex: 10,
    fontSize: fonts.uiSize,
    lineHeight: fonts.uiLine,
    fontWeight: 500,
    color: colors.accent,
  },
  heading: {
    paddingInline: space[1],
    fontSize: fonts.captionSize,
    lineHeight: fonts.captionLine,
    fontWeight: 500,
    color: colors.textMuted,
  },
  chipRemove: {
    position: "relative",
    width: 16,
    height: 16,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 0,
    borderRadius: radius.full,
    backgroundColor: "transparent",
    color: colors.textFaint,
    cursor: "pointer",
    padding: 0,
    flexShrink: 0,
    "::before": {
      content: "",
      position: "absolute",
      insetBlock: -4,
      insetInline: -4,
    },
    "@media (hover: hover)": {
      ":hover": { color: colors.text, backgroundColor: colors.surfaceHover },
    },
  },
  chevron: {
    width: 16,
    height: 16,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    lineHeight: 0,
    flexShrink: 0,
    "@media (prefers-reduced-motion: no-preference)": {
      transitionProperty: "transform",
      transitionDuration: "150ms",
    },
  },
  chevronOpen: {
    transform: "rotate(180deg)",
  },
  attachments: {
    display: "flex",
    flexWrap: "wrap",
    gap: space[2],
  },
  file: {
    display: "inline-flex",
    alignItems: "center",
    gap: space[2],
    height: 36,
    maxWidth: "100%",
    paddingInlineStart: 4,
    paddingInlineEnd: space[2],
    borderRadius: radius.lg,
    backgroundColor: colors.surfaceHover,
    borderWidth: 0,
    color: colors.text,
    fontSize: fonts.uiSize,
    lineHeight: fonts.uiLine,
    cursor: "default",
    fontFamily: "inherit",
    textAlign: "start",
    ":active": { transform: "scale(0.96)" },
    "@media (prefers-reduced-motion: no-preference)": {
      transitionProperty: "transform, background-color",
      transitionDuration: "150ms",
      transitionTimingFunction: "ease-out",
    },
    "@media (hover: hover)": {
      ":hover": { backgroundColor: colors.surfaceActive },
    },
  },
  badge: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minWidth: 36,
    height: 24,
    paddingInline: 6,
    borderRadius: 6,
    color: "oklch(0.99 0 0)",
    fontSize: fonts.microSize,
    fontWeight: 650,
    letterSpacing: fonts.microTrack,
    textTransform: "uppercase",
  },
  fileMeta: {
    display: "flex",
    alignItems: "baseline",
    gap: space[2],
    minWidth: 0,
  },
  fileName: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: fonts.captionSize,
    color: colors.text,
  },
  fileSize: {
    flexShrink: 0,
    fontSize: fonts.microSize,
    color: colors.textFaint,
    fontVariantNumeric: "tabular-nums",
  },
  foot: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[3],
    paddingBlockStart: space[1],
    flexWrap: "wrap",
  },
  tools: {
    display: "flex",
    alignItems: "center",
    gap: space[2],
  },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: space[2],
  },
  note: {
    fontSize: fonts.captionSize,
    lineHeight: fonts.captionLine,
    color: colors.textMuted,
    textWrap: "pretty",
  },
  saveStatus: {
    color: colors.textFaint,
    fontSize: fonts.captionSize,
    lineHeight: fonts.captionLine,
  },
  error: {
    fontSize: fonts.captionSize,
    lineHeight: fonts.captionLine,
    color: colors.text,
    textWrap: "pretty",
    paddingBlockStart: space[2],
  },
});

function formatSize(value: number) {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function badgeColor(name: string) {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "png" || ext === "jpg" || ext === "jpeg" || ext === "webp") {
    return "oklch(0.72 0.14 75)";
  }
  if (ext === "gif") return "oklch(0.62 0.18 300)";
  if (ext === "pdf") return "oklch(0.62 0.18 25)";
  return "var(--color-5)";
}

function fileExt(name: string) {
  return (name.split(".").pop() ?? "file").slice(0, 4).toUpperCase();
}

type SendError = { field?: "from" | "to" | "cc" | "bcc"; message: string };

function originalNote(attachments: number) {
  if (attachments === 0) return "The original message is added when you send.";
  if (attachments === 1) {
    return "The original message and its attachment are added when you send.";
  }
  return `The original message and its ${attachments} attachments are added when you send.`;
}

export function DraftStatusText({ status }: { status: DraftStatus }) {
  return (
    <span role="status" aria-live="polite" {...stylex.props(styles.saveStatus)}>
      {status === "saving"
        ? "Saving…"
        : status === "saved"
          ? "Saved to Drafts"
          : status === "error"
            ? "Not saved"
            : ""}
    </span>
  );
}

export function CompactComposer({
  accountId,
  demoMode,
  mode,
  heading,
  initial,
  original,
  sending,
  recalledFiles,
  animateEntrance = true,
  onSend,
  onClose,
}: {
  accountId: string;
  demoMode: boolean;
  mode: ReplyMode;
  heading: string;
  initial: ComposeInput;
  /** What a forward carries along, for its note and the size limit. */
  original: { attachments: ReadonlyArray<{ size: number }> };
  sending: boolean;
  recalledFiles?: File[];
  /** Animate only when the composer is entering from its hidden state. */
  animateEntrance?: boolean;
  onSend: (input: ComposeInput, files?: File[]) => Promise<string | null>;
  onClose: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const [showCc, setShowCc] = useState(false);
  const [start, setStart] = useState(() => {
    const { files = [], ...input } = initial;
    return { mode, input, files: recalledFiles ?? files };
  });
  const [draft, setDraft] = useState<ComposeInput>(start.input);
  const [files, setFiles] = useState<File[]>(start.files);
  const [entered, setEntered] = useState(!animateEntrance);
  const [busy, setBusy] = useState(false);
  const [sendError, setSendError] = useState<SendError | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);

  if (start.mode !== mode) {
    // Switching between Reply, Reply all and Forward keeps what was written
    // and only changes who it goes to and what it answers.
    const { files: startFiles } = start;
    const next = { ...initial };
    delete next.files;
    setStart({ mode, input: next, files: startFiles });
    setDraft((current) => editDraftFields(current, {
      to:
        current.to === start.input.to
          ? next.to
          : mode === "replyAll"
            ? joinAddresses([
                ...splitAddresses(current.to),
                ...splitAddresses(next.to),
              ])
            : current.to,
      subject: next.subject,
      inReplyTo: next.inReplyTo,
      threadId: next.threadId,
      forwardOf: next.forwardOf,
    }));
    setSendError(null);
  }

  const editDraft = (patch: Partial<ComposeInput>) => {
    setSendError(null);
    setDraft((current) => editDraftFields(current, patch));
  };

  const editFiles = (next: (current: File[]) => File[]) => {
    setSendError(null);
    setDraft((current) => ({ ...current, sendId: undefined }));
    setFiles(next);
  };

  const { dragging, onDragOver, onDragEnter, onDragLeave, onDrop } = useFileDrop(
    (dropped) => editFiles((current) => [...current, ...dropped]),
  );

  useEffect(() => {
    if (!animateEntrance) return;
    const frame = requestAnimationFrame(() => {
      requestAnimationFrame(() => setEntered(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [animateEntrance]);

  // The editor reports its own markup for untouched text, so compare words.
  const edited =
    draft.from !== start.input.from ||
    draft.to !== start.input.to ||
    (draft.cc ?? "") !== (start.input.cc ?? "") ||
    (draft.bcc ?? "") !== (start.input.bcc ?? "") ||
    draft.text.trim() !== start.input.text.trim() ||
    files !== start.files;
  // A recalled message is only on this screen until it is saved again.
  const recalled = initial.files !== undefined;

  const autosave = useDraftAutosave({
    accountId,
    demoMode,
    input: draft,
    files,
    enabled: edited || recalled,
    alreadySaved: false,
  });

  const discard = () => {
    if (edited || recalled || autosave.hasDraft) setDiscardOpen(true);
    else onClose();
  };

  const discardDraft = async () => {
    try {
      await autosave.discard();
    } catch (error) {
      setSendError({
        message:
          error instanceof Error ? error.message : "Unable to discard this draft.",
      });
      return;
    }
    onClose();
  };

  const fail = (error: SendError) => {
    setSendError(error);
    if (error.field) document.getElementById(`reply-${error.field}`)?.focus();
  };

  const submit = async () => {
    if (submitting.current) return;
    const pending = (
      document.getElementById("reply-to") as HTMLInputElement | null
    )?.value;
    const to = joinAddresses([
      ...splitAddresses(draft.to),
      ...splitAddresses(pending),
    ]);
    const input = pending?.trim() ? editDraftFields(draft, { to }) : { ...draft, to };
    if (input.from !== undefined && !isSendableFrom(input.from)) {
      fail({ field: "from", message: "Enter a valid sender address." });
      return;
    }
    const recipients = recipientError(input);
    if (recipients) {
      fail(recipients);
      return;
    }
    const included = input.forwardOf
      ? original.attachments.reduce((sum, file) => sum + file.size, 0)
      : 0;
    const attachments = attachmentError(files, included);
    if (attachments) {
      fail({ message: attachments });
      return;
    }

    submitting.current = true;
    setBusy(true);
    const draftId = await autosave.finish();
    const error = await onSend({ ...input, draftId }, files);
    submitting.current = false;
    setBusy(false);
    if (error) {
      autosave.reopen();
      fail({ message: error });
      return;
    }
    onClose();
  };

  const errorIdFor = (field: SendError["field"]) =>
    sendError?.field === field ? "reply-send-error" : undefined;
  const ccVisible = showCc || Boolean(draft.cc) || Boolean(draft.bcc);

  return (
    <div
      {...stylex.props(styles.card, entered ? styles.cardIn : styles.cardEnter)}
      inert={sending}
      aria-busy={sending}
      onDragOver={onDragOver}
      onDragEnter={onDragEnter}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      style={{ position: "relative" }}
    >
      {dragging ? <div {...stylex.props(styles.dropOverlay)}>Drop files here</div> : null}
      <ConfirmDialog
        open={discardOpen}
        title="Discard draft?"
        description="This draft and its attachments will be permanently deleted."
        confirmLabel="Discard draft"
        onOpenChange={setDiscardOpen}
        onConfirm={discardDraft}
      />
      <div {...stylex.props(styles.heading)}>{heading}</div>
      {draft.from !== undefined ? (
        <SenderField
          id="reply-from"
          value={draft.from}
          placement="above"
          raised
          onChange={(from) => editDraft({ from })}
        />
      ) : null}
      <AddressField
        id="reply-to"
        label="To"
        compact
        value={draft.to}
        placeholder="name@example.com"
        errorId={errorIdFor("to")}
        onChange={(to) => editDraft({ to })}
        onEdit={() => setSendError(null)}
        extra={
          // Filled-in Cc and Bcc fields stay in view, so there is no hiding them.
          draft.cc || draft.bcc ? undefined : (
            <IconButton
              type="button"
              aria-label={showCc ? "Hide Cc and Bcc" : "Show Cc and Bcc"}
              aria-expanded={showCc}
              onClick={() => setShowCc((value) => !value)}
            >
              <span {...stylex.props(styles.chevron, showCc && styles.chevronOpen)}>
                <Icons.chevronDown size={13} />
              </span>
            </IconButton>
          )
        }
      />
      {ccVisible ? (
        <>
          <AddressField
            id="reply-cc"
            label="Cc"
            compact
            value={draft.cc ?? ""}
            placeholder="name@example.com"
            errorId={errorIdFor("cc")}
            onChange={(cc) => editDraft({ cc })}
            onEdit={() => setSendError(null)}
          />
          <AddressField
            id="reply-bcc"
            label="Bcc"
            compact
            value={draft.bcc ?? ""}
            placeholder="name@example.com"
            errorId={errorIdFor("bcc")}
            onChange={(bcc) => editDraft({ bcc })}
            onEdit={() => setSendError(null)}
          />
        </>
      ) : null}
      <RichTextComposer
        initialText={start.input.text}
        initialHtml={start.input.html}
        onChange={(value) => editDraft(value)}
      >
        <RichTextEditor
          placeholder={mode === "forward" ? "Add a message…" : "Write a reply…"}
          autoFocus
          suppressFocusRing
          autoFocusSelection="rootStart"
          onEscape={discard}
          onSubmit={() => void submit()}
        />
        {draft.forwardOf ? (
          <p {...stylex.props(styles.note)}>
            {originalNote(original.attachments.length)}
          </p>
        ) : null}
        {files.length ? (
          <div {...stylex.props(styles.attachments)}>
            {files.map((file, index) => (
              <div key={`${file.name}-${index}`} {...stylex.props(styles.file)}>
                <span
                  {...stylex.props(styles.badge)}
                  style={{ backgroundColor: badgeColor(file.name) }}
                >
                  {fileExt(file.name)}
                </span>
                <span {...stylex.props(styles.fileMeta)}>
                  <span {...stylex.props(styles.fileName)} title={file.name}>
                    {file.name}
                  </span>
                  <span {...stylex.props(styles.fileSize)}>{formatSize(file.size)}</span>
                </span>
                <button
                  type="button"
                  {...stylex.props(styles.chipRemove)}
                  aria-label={`Remove ${file.name}`}
                  onClick={() =>
                    editFiles((current) => current.filter((_, i) => i !== index))
                  }
                >
                  <Icons.close size={10} />
                </button>
              </div>
            ))}
          </div>
        ) : null}
        {sendError ? (
          <div id="reply-send-error" role="alert" {...stylex.props(styles.error)}>
            {sendError.message}
          </div>
        ) : null}
        <div {...stylex.props(styles.foot)}>
          <div {...stylex.props(styles.tools)}>
            <input
              ref={fileRef}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                const next = Array.from(event.target.files ?? []);
                if (next.length) editFiles((current) => [...current, ...next]);
                event.target.value = "";
              }}
            />
            <IconButton
              type="button"
              aria-label="Attach files"
              onClick={() => fileRef.current?.click()}
            >
              <Icons.paperclip size={16} />
            </IconButton>
            <RichTextToolbar />
            <DraftStatusText status={autosave.status} />
          </div>
          <div {...stylex.props(styles.actions)}>
            <Button type="button" variant="ghost" onClick={discard}>
              Discard
            </Button>
            <Button
              type="button"
              variant="soft"
              disabled={sending || busy}
              onClick={() => void submit()}
            >
              {sending || busy ? "Sending" : "Send"}
            </Button>
          </div>
        </div>
      </RichTextComposer>
    </div>
  );
}
