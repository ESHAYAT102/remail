"use client";

import { useEffect, useRef, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { SenderField } from "@/components/mail/sender-alias-input";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Icons } from "@/components/ui/icons";
import {
  RichTextComposer,
  RichTextEditor,
  RichTextToolbar,
} from "@/components/mail/rich-text-editor";
import { colors, elevation, fonts, radius, space } from "@/theme/tokens.stylex";
import { hasAuthoredComposeText } from "@/lib/mail/composer-footer";
import type { ComposeInput } from "@/lib/mail/types";
import { AddressField } from "@/components/mail/address-field";
import { joinAddresses, recipientError, splitAddresses } from "@/lib/mail/addresses";
import { attachmentError } from "@/lib/mail/attachment-limits";
import { isSendableFrom } from "@/lib/mail/sender-aliases";
import { useDraftAutosave } from "@/lib/mail/use-draft-autosave";
import { editDraftFields } from "@/lib/mail/draft-saver";
import { DraftStatusText } from "./compact-composer";
import { useFileDrop } from "./use-file-drop";

const styles = stylex.create({
  backdrop: {
    position: "fixed",
    inset: 0,
    backgroundColor: "oklch(0 0 0 / 0.56)",
    backdropFilter: "blur(12px)",
    WebkitBackdropFilter: "blur(12px)",
    overscrollBehavior: "contain",
  },
  popup: {
    position: "fixed",
    top: "50%",
    left: "50%",
    transform: "translate(-50%, -50%)",
    display: "flex",
    flexDirection: "column",
    width: "min(640px, calc(100vw - 32px))",
    height: "min(560px, calc(100dvh - 48px))",
    backgroundColor: colors.surface,
    backgroundImage: colors.raised,
    borderRadius: radius["2xl"],
    boxShadow: elevation.overlay,
    outline: "none",
    overflow: "hidden",
    overscrollBehavior: "contain",
    zIndex: 10001,
    "@media (prefers-reduced-motion: no-preference)": {
      transitionProperty: "opacity, transform, width, height",
      transitionDuration: "180ms",
      transitionTimingFunction: "cubic-bezier(0.2, 0, 0, 1)",
    },
    "[data-starting-style]": {
      opacity: 0,
      transform: "translate(-50%, calc(-50% + 8px))",
    },
    "[data-ending-style]": {
      opacity: 0,
      transform: "translate(-50%, calc(-50% + 6px))",
    },
  },
  popupExpanded: {
    width: "min(960px, calc(100vw - 24px))",
    height: "calc(100dvh - 24px)",
  },
  chrome: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    width: "100%",
    gap: space[3],
    paddingInline: space[5],
    paddingBlockStart: space[3],
    paddingBlockEnd: space[1],
    flexShrink: 0,
    "@media (max-width: 640px)": {
      paddingInline: space[4],
    },
  },
  recipients: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: space[2],
  },
  windowActions: {
    display: "flex",
    alignItems: "center",
    gap: 2,
    paddingBlockStart: 2,
    flexShrink: 0,
  },
  body: {
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    paddingInline: space[5],
    paddingBlockEnd: space[4],
    position: "relative",
    "@media (max-width: 640px)": {
      paddingInline: space[4],
    },
  },
  dropOverlay: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    position: "absolute",
    inset: 0,
    margin: space[4],
    borderRadius: radius.xl,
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
  messageWrap: {
    flex: 1,
    minHeight: 0,
    display: "flex",
  },
  subjectWrap: {
    fontSize: fonts.titleSize,
    lineHeight: fonts.titleLine,
    fontWeight: 600,
    paddingBlockStart: space[4],
    paddingBlockEnd: space[4],
  },
  subject: {
    width: "100%",
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.text,
    font: "inherit",
    outline: "none",
  },
  placeholder: {
    "::placeholder": {
      color: colors.textFaint,
      fontWeight: 450,
    },
  },
  attachments: {
    display: "flex",
    flexWrap: "wrap",
    gap: space[2],
    paddingBlockStart: space[3],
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
    paddingInline: space[5],
    paddingBlock: space[4],
    flexWrap: "wrap",
    "@media (max-width: 640px)": {
      paddingInline: space[4],
    },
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
  error: {
    fontSize: fonts.captionSize,
    lineHeight: fonts.captionLine,
    color: colors.text,
    textWrap: "pretty",
    paddingBlockStart: space[2],
    paddingInline: space[5],
    "@media (max-width: 640px)": {
      paddingInline: space[4],
    },
  },
  note: {
    fontSize: fonts.captionSize,
    lineHeight: fonts.captionLine,
    color: colors.textMuted,
    textWrap: "pretty",
    paddingBlockStart: space[3],
  },
});

function filesFromDraft(input: ComposeInput | null | undefined) {
  return (input?.attachments ?? []).map((attachment) => {
    const binary = atob(attachment.data.replace(/\s/g, ""));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return new File([bytes], attachment.filename, {
      type: attachment.mimeType,
    });
  });
}

function hasDraftContent(input: ComposeInput, files: File[]) {
  return Boolean(
    input.draftId ||
      input.forwardOf ||
      input.to ||
      input.cc ||
      input.bcc ||
      input.subject ||
      hasAuthoredComposeText(input.text) ||
      files.length,
  );
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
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

export function StandaloneComposer({
  recalledFiles,
  demoMode,
  accountId,
  senderEmail,
  editableSender,
  supportsDrafts,
  open,
  sending,
  initial,
  recalled,
  onOpenChange,
  onSend,
}: {
  accountId: string;
  senderEmail: string;
  editableSender: boolean;
  supportsDrafts: boolean;
  open: boolean;
  sending: boolean;
  recalledFiles?: File[];
  demoMode: boolean;
  initial: ComposeInput;
  /** A queued message pulled back out of the undo window. */
  recalled?: ComposeInput | null;
  onOpenChange: (open: boolean) => void;
  onSend: (input: ComposeInput, files?: File[]) => Promise<string | null>;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const toRef = useRef<HTMLInputElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [showCc, setShowCc] = useState(false);
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  // Decoding saved attachments is slow, so read the starting content once.
  const [start] = useState(() => {
    const files = recalledFiles ?? initial.files ?? filesFromDraft(initial);
    const input = {
      ...initial,
      from: editableSender ? initial.from ?? senderEmail : initial.from,
    };
    delete input.files;
    delete input.attachments;
    return { input, files };
  });
  const [draft, setDraft] = useState<ComposeInput>(start.input);
  const [files, setFiles] = useState<File[]>(start.files);
  const [sendError, setSendError] = useState<SendError | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const hasContent = hasDraftContent(draft, files);
  const autosave = useDraftAutosave({
    accountId,
    demoMode,
    input: draft,
    files,
    enabled: open && supportsDrafts && hasContent,
    alreadySaved: Boolean(initial.draftId) && !recalled,
  });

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
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "f" || (!event.ctrlKey && !event.metaKey)) {
        return;
      }
      event.preventDefault();
      setExpanded((current) => !current);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const discard = () => {
    if (hasContent || autosave.hasDraft) setDiscardOpen(true);
    else onOpenChange(false);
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
    onOpenChange(false);
  };

  /** Closing drops what is on screen, so it waits until Drafts has it. */
  const saveAndClose = async () => {
    try {
      await autosave.saveNow();
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : "Unable to save this draft.";
      setSendError({
        message: `${reason} To close without saving, discard the draft.`,
      });
      return;
    }
    onOpenChange(false);
  };

  const fail = (error: SendError) => {
    setSendError(error);
    if (error.field) document.getElementById(`compose-${error.field}`)?.focus();
  };

  const submit = async () => {
    if (submitting.current) return;
    const pending = (
      document.getElementById("compose-to") as HTMLInputElement | null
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
    const attachments = attachmentError(files);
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
    }
  };

  const errorIdFor = (field: SendError["field"]) =>
    sendError?.field === field ? "compose-send-error" : undefined;
  const ccVisible = showCc || Boolean(draft.cc) || Boolean(draft.bcc);

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else void saveAndClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className={stylex.props(styles.backdrop).className} />
        <Dialog.Popup
          aria-busy={busy || sending}
          initialFocus={toRef}
          {...stylex.props(styles.popup, expanded && styles.popupExpanded)}
        >
          <Dialog.Title className="sr-only">New email</Dialog.Title>
          <Dialog.Description className="sr-only">
            Write and send a new message.
          </Dialog.Description>
          <div {...stylex.props(styles.chrome)} inert={busy || sending}>
            <div {...stylex.props(styles.recipients)}>
              {editableSender ? (
                <SenderField
                  id="compose-from"
                  value={draft.from ?? senderEmail}
                  raised
                  tabIndex={1}
                  onChange={(from) => editDraft({ from })}
                />
              ) : null}
              <AddressField
                id="compose-to"
                inputRef={toRef}
                tabIndex={2}
                label="To"
                value={draft.to}
                placeholder="name@example.com"
                errorId={errorIdFor("to")}
                onChange={(to) => editDraft({ to })}
                onEdit={() => setSendError(null)}
                extra={
                  // Filled-in Cc and Bcc fields stay in view, so there is no
                  // hiding them.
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
                    id="compose-cc"
                    label="Cc"
                    value={draft.cc ?? ""}
                    placeholder="name@example.com"
                    errorId={errorIdFor("cc")}
                    onChange={(cc) => editDraft({ cc })}
                    onEdit={() => setSendError(null)}
                  />
                  <AddressField
                    id="compose-bcc"
                    label="Bcc"
                    value={draft.bcc ?? ""}
                    placeholder="name@example.com"
                    errorId={errorIdFor("bcc")}
                    onChange={(bcc) => editDraft({ bcc })}
                    onEdit={() => setSendError(null)}
                  />
                </>
              ) : null}
            </div>
            <div {...stylex.props(styles.windowActions)}>
              <IconButton
                type="button"
                aria-label={expanded ? "Exit full screen" : "Full screen"}
                onClick={() => setExpanded((value) => !value)}
              >
                {expanded ? <Icons.unexpand size={14} /> : <Icons.expand size={14} />}
              </IconButton>
              <Dialog.Close
                render={
                  <IconButton type="button" aria-label="Close composer">
                    <Icons.close size={12} />
                  </IconButton>
                }
              />
            </div>
          </div>
          <RichTextComposer
            initialText={start.input.text}
            initialHtml={start.input.html}
            onChange={(value) => editDraft(value)}
          >
            <div
              {...stylex.props(styles.body)}
              inert={busy || sending}
              onDragOver={onDragOver}
              onDragEnter={onDragEnter}
              onDragLeave={onDragLeave}
              onDrop={onDrop}
            >
              {dragging ? <div {...stylex.props(styles.dropOverlay)}>Drop files here</div> : null}
              <label {...stylex.props(styles.subjectWrap)}>
                <span className="sr-only">Subject</span>
                <input
                  {...stylex.props(styles.subject, styles.placeholder)}
                  tabIndex={3}
                  data-suppress-focus-ring
                  name="subject"
                  placeholder="Subject"
                  value={draft.subject}
                  onChange={(event) => editDraft({ subject: event.target.value })}
                />
              </label>
              <div {...stylex.props(styles.messageWrap)}>
                <RichTextEditor
                  placeholder="Write your message…"
                  expanded
                  tabIndex={4}
                  suppressFocusRing
                  onTab={() => {
                    document
                      .querySelector<HTMLButtonElement>(
                        "[data-compose-attachment], [data-compose-toolbar] button:not(:disabled)",
                      )
                      ?.focus();
                  }}
                  onSubmit={() => void submit()}
                />
              </div>
              {draft.forwardOf ? (
                <p {...stylex.props(styles.note)}>
                  The original message and its attachments are added when you send.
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
                        <span {...stylex.props(styles.fileSize)}>
                          {formatSize(file.size)}
                        </span>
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
            </div>
            {sendError ? (
              <div id="compose-send-error" role="alert" {...stylex.props(styles.error)}>
                {sendError.message}
              </div>
            ) : null}
            <div {...stylex.props(styles.foot)} inert={busy || sending}>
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
                  data-compose-attachment
                  aria-label="Attach files"
                  onClick={() => fileRef.current?.click()}
                >
                  <Icons.paperclip size={16} />
                </IconButton>
                <RichTextToolbar composeToolbar />
                {supportsDrafts ? <DraftStatusText status={autosave.status} /> : null}
              </div>
              <div {...stylex.props(styles.actions)}>
                <Button type="button" variant="ghost" onClick={discard}>
                  Discard
                </Button>
                {supportsDrafts ? (
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={sending || busy || !hasContent}
                    onClick={() => void saveAndClose()}
                  >
                    Save as draft
                  </Button>
                ) : null}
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
        </Dialog.Popup>
      </Dialog.Portal>
      <ConfirmDialog
        open={discardOpen}
        title="Discard draft?"
        description="This draft and its attachments will be permanently deleted."
        confirmLabel="Discard draft"
        onOpenChange={setDiscardOpen}
        onConfirm={discardDraft}
      />
    </Dialog.Root>
  );
}
