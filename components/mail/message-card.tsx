"use client";

import { useId, useMemo, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Icons } from "@/components/ui/icons";
import { colors, elevation, fonts, radius, space } from "@/theme/tokens.stylex";
import { bytes, formatTime, formatWhen } from "@/lib/format";
import { isOwnAddress } from "@/lib/mail/identity";
import { isShownInBody } from "@/lib/mail/inline-images";
import { findVerificationCode } from "@/lib/mail/verification-code";
import type { Address, Attachment, Message } from "@/lib/mail/types";
import type { ThemePreference } from "@/lib/preferences";
import { MessageBody } from "./message-body";
import { AttachmentPreview } from "./attachment-preview";
import { CopyCodeButton } from "./copy-code-button";

/** How far the attachment tray tucks under the card's bottom corners. */
const radiusOverlap = 20;

const styles = stylex.create({
  stack: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
  },
  card: {
    position: "relative",
    zIndex: 1,
    display: "flex",
    flexDirection: "column",
    gap: space[3],
    paddingInline: space[4],
    paddingBlock: space[3],
    borderRadius: radius["3xl"],
    borderWidth: 0,
    /* A thread stacks a dozen of these. The big card shadow pools where they
       meet, so each one gets the quiet ring instead. */
    boxShadow: elevation.control,
    backgroundColor: colors.surface,
  },
  head: {
    display: "flex",
    alignItems: "center",
    gap: space[2],
    minWidth: 0,
  },
  who: {
    display: "flex",
    alignItems: "baseline",
    gap: space[2],
    minWidth: 0,
    flex: 1,
  },
  sender: {
    flexShrink: 0,
    maxWidth: "60%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: fonts.uiSize,
    lineHeight: fonts.uiLine,
    fontWeight: 600,
    color: colors.text,
    margin: 0,
  },
  audience: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: fonts.captionSize,
    lineHeight: fonts.captionLine,
    color: colors.textFaint,
  },
  when: {
    flexShrink: 0,
    fontSize: fonts.captionSize,
    lineHeight: fonts.captionLine,
    color: colors.textFaint,
    fontVariantNumeric: "tabular-nums",
  },
  toggle: {
    "@media (hover: none)": { minWidth: 44, minHeight: 44 },
  },
  expanded: { transform: "rotate(180deg)" },
  details: {
    display: "grid",
    gridTemplateColumns: "max-content minmax(0, 1fr)",
    columnGap: space[3],
    rowGap: space[2],
    margin: 0,
    padding: space[3],
    backgroundColor: colors.shell,
    borderRadius: radius.xl,
    fontSize: fonts.bodySize,
    lineHeight: fonts.bodyLine,
    color: colors.text,
    overflowWrap: "anywhere",
  },
  term: {
    color: colors.textMuted,
    fontWeight: 500,
  },
  value: { margin: 0 },
  options: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space[1],
    marginBlockEnd: space[3],
    fontSize: fonts.uiSize,
    lineHeight: fonts.uiLine,
  },
  destination: {
    display: "block",
    maxWidth: "100%",
    minHeight: 24,
    overflowWrap: "anywhere",
    color: colors.accentText,
    textDecorationLine: "underline",
    textUnderlinePosition: "from-font",
    textDecorationThickness: "from-font",
    "@media (hover: none)": { minHeight: 44 },
  },
  body: {
    minWidth: 0,
  },
  /* Attachments ride under the message like a second sheet, so the card above
     stays purely the message the sender wrote. */
  tray: {
    display: "flex",
    flexWrap: "wrap",
    gap: space[2],
    marginTop: -radiusOverlap,
    paddingTop: radiusOverlap + 10,
    paddingInline: space[4],
    paddingBottom: space[3],
    borderEndStartRadius: radius["3xl"],
    borderEndEndRadius: radius["3xl"],
    boxShadow: elevation.control,
    backgroundColor: colors.shell,
  },
  file: {
    display: "inline-flex",
    alignItems: "center",
    gap: 8,
    maxWidth: "100%",
    width: "auto",
    height: 36,
    paddingInline: 10,
    borderWidth: 0,
    borderRadius: radius.lg,
    backgroundColor: colors.surfaceHover,
    color: colors.textMuted,
    fontFamily: "inherit",
    fontSize: fonts.uiSize,
    lineHeight: fonts.uiLine,
    fontWeight: 450,
    cursor: "pointer",
    textAlign: "start",
    textDecoration: "none",
    /* Downloads are a primary action; give them a full touch target where
       there is no hover to aim with. */
    "@media (hover: none)": {
      minHeight: 44,
    },
    ":active": { transform: "scale(0.96)" },
    "@media (prefers-reduced-motion: no-preference)": {
      transitionProperty: "transform, color, background-color",
      transitionDuration: "150ms",
      transitionTimingFunction: "ease-out",
    },
    "@media (hover: hover)": {
      ":hover": { backgroundColor: colors.surfaceActive, color: colors.text },
    },
  },
  fileName: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  fileSize: {
    flexShrink: 0,
    color: colors.textFaint,
    fontSize: fonts.captionSize,
    lineHeight: fonts.captionLine,
    fontVariantNumeric: "tabular-nums",
  },
});

type MessageCardFrameProps = {
  senderId: string;
  avatarName: string;
  senderLabel: string;
  senderTitle: string;
  audience?: string | null;
  date: string;
  details?: React.ReactNode;
  children: React.ReactNode;
  after?: React.ReactNode;
  busy?: boolean;
};

/** Shared message geometry for delivered and queued mail in a thread. */
export function MessageCardFrame({
  senderId,
  avatarName,
  senderLabel,
  senderTitle,
  audience,
  date,
  details,
  children,
  after,
  busy,
}: MessageCardFrameProps) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  return (
    <article {...stylex.props(styles.stack)} aria-labelledby={senderId} aria-busy={busy}>
      <div {...stylex.props(styles.card)}>
        <header {...stylex.props(styles.head)}>
          <Avatar name={avatarName} />
          <div {...stylex.props(styles.who)}>
            <h3 id={senderId} {...stylex.props(styles.sender)} title={senderTitle}>
              {senderLabel}
            </h3>
            {audience ? <span {...stylex.props(styles.audience)}>{audience}</span> : null}
          </div>
          <time dateTime={date} title={formatWhen(date)} {...stylex.props(styles.when)}>
            {formatTime(date)}
          </time>
          {details ? (
            <IconButton
              type="button"
              aria-label={`Message details for ${senderTitle}`}
              title={expanded ? "Hide message details" : "Show message details"}
              aria-expanded={expanded}
              aria-controls={detailsId}
              onClick={() => setExpanded(!expanded)}
              {...stylex.props(styles.toggle)}
            >
              <Icons.chevronDown size={16} {...stylex.props(expanded && styles.expanded)} />
            </IconButton>
          ) : null}
        </header>
        {details ? <div id={detailsId} hidden={!expanded}>{expanded && details}</div> : null}
        <div {...stylex.props(styles.body)}>{children}</div>
      </div>
      {after}
    </article>
  );
}

function label(address: Address, ownEmails: readonly string[]) {
  if (isOwnAddress(address.email, ownEmails)) return "me";
  return address.name || address.email;
}

function AddressRow({ title, addresses }: { title: string; addresses?: Address[] }) {
  if (!addresses?.length) return null;
  return (
    <>
      <dt {...stylex.props(styles.term)}>{title}</dt>
      <dd {...stylex.props(styles.value)}>
        {addresses.map(({ name, email }, index) => (
          <div key={index}>
            {name && name !== email ? <><bdi>{name}</bdi>{" "}</> : null}
            <bdi dir="ltr">{email}</bdi>
          </div>
        ))}
      </dd>
    </>
  );
}

function MessageDetails({ message }: { message: Message }) {
  return (
    <dl {...stylex.props(styles.details)}>
      <AddressRow title="From" addresses={[message.from]} />
      <AddressRow title="Reply-to" addresses={message.replyTo} />
      <AddressRow title="To" addresses={message.to} />
      <AddressRow title="Cc" addresses={message.cc} />
      <AddressRow title="Bcc" addresses={message.bcc} />
      <dt {...stylex.props(styles.term)}>Date</dt>
      <dd {...stylex.props(styles.value)}>
        <time dateTime={message.date}>
          {new Date(message.date).toLocaleString("en-US", {
            dateStyle: "long",
            timeStyle: "long",
          })}
        </time>
      </dd>
      <dt {...stylex.props(styles.term)}>Subject</dt>
      <dd {...stylex.props(styles.value)}><bdi>{message.subject || "(no subject)"}</bdi></dd>
    </dl>
  );
}

function Unsubscribe({ url, mailto }: NonNullable<Message["unsubscribe"]>) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return (
    <div {...stylex.props(styles.options)}>
      <Button
        type="button"
        variant="ghost"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setExpanded(!expanded)}
        {...stylex.props(styles.toggle)}
      >
        Unsubscribe
        <Icons.chevronDown size={14} {...stylex.props(expanded && styles.expanded)} />
      </Button>
      <div id={id} hidden={!expanded}>
        {expanded && url ? (
          <a href={url} target="_blank" rel="noopener noreferrer" {...stylex.props(styles.destination)}>
            Open unsubscribe page at <bdi dir="ltr">{new URL(url).host}</bdi>
          </a>
        ) : null}
        {expanded && mailto ? (
          <a href={mailto} rel="noreferrer" {...stylex.props(styles.destination)}>
            Draft unsubscribe email to <bdi dir="ltr">{mailto.slice(7).split("?")[0]}</bdi>
          </a>
        ) : null}
      </div>
    </div>
  );
}

/** "to me", "to me and Mira Chen", "to Mira Chen and 2 others". */
function audience(message: Message, ownEmails: readonly string[]) {
  const names = [...message.to, ...(message.cc ?? [])].map((item) =>
    label(item, ownEmails),
  );
  if (names.length === 0) return null;
  if (names.length <= 2) return `to ${names.join(" and ")}`;
  return `to ${names[0]} and ${names.length - 1} others`;
}

export function MessageCard({
  accountId,
  message,
  ownEmails,
  loadRemoteImages,
  theme,
}: {
  accountId: string;
  message: Message;
  ownEmails: readonly string[];
  loadRemoteImages: boolean;
  theme: ThemePreference;
}) {
  const sender = message.from.name || message.from.email;
  const isMe = message.sentByUser ?? isOwnAddress(message.from.email, ownEmails);
  const files = message.attachments.filter(
    (file) => !file.inline || !isShownInBody(file, message.html),
  );
  const to = audience(message, ownEmails);
  const senderId = `msg-from-${message.id}`;
  const code = useMemo(
    () => (isMe ? null : findVerificationCode(message.subject, message.text)),
    [isMe, message.subject, message.text],
  );
  const [previewFile, setPreviewFile] = useState<Attachment | null>(null);

  return (
    <>
      <MessageCardFrame
        senderId={senderId}
        avatarName={message.from.email}
        senderLabel={isMe ? "You" : sender}
        senderTitle={message.from.email}
        audience={to}
        date={message.date}
        details={<MessageDetails message={message} />}
        after={
          files.length > 0 ? (
            <div {...stylex.props(styles.tray)}>
              {files.map((file) => (
                <button
                  key={file.id}
                  type="button"
                  onClick={() => setPreviewFile(file)}
                  {...stylex.props(styles.file)}
                >
                  <Icons.attach size={14} />
                  <span {...stylex.props(styles.fileName)}>{file.filename}</span>
                  <span {...stylex.props(styles.fileSize)}>{bytes(file.size)}</span>
                </button>
              ))}
            </div>
          ) : null
        }
      >
        {!message.sentByUser && message.unsubscribe ? (
          <Unsubscribe {...message.unsubscribe} />
        ) : null}
        {code ? <CopyCodeButton key={code} code={code} /> : null}
        <MessageBody
          html={message.html}
          text={message.text}
          attachments={message.attachments}
          accountId={accountId}
          label={`Message from ${sender}`}
          labelledBy={senderId}
          loadRemoteImages={loadRemoteImages}
          theme={theme}
        />
      </MessageCardFrame>
      <AttachmentPreview
        attachment={previewFile ?? files[0]}
        accountId={accountId}
        open={previewFile !== null}
        onClose={() => setPreviewFile(null)}
      />
    </>
  );
}
