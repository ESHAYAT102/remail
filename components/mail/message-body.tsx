"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Button } from "@/components/ui/button";
import { colors, fonts, space } from "@/theme/tokens.stylex";
import { isShownInBody, sameInlineImages } from "@/lib/mail/inline-images";
import { plainTextLinks } from "@/lib/mail/reading-links";
import {
  rewriteCidImages,
  sanitizeEmailHtml,
  wrapEmailDocument,
} from "@/lib/render/sanitize";
import type { Attachment } from "@/lib/mail/types";
import type { ThemePreference } from "@/lib/preferences";

const styles = stylex.create({
  frame: {
    width: "100%",
    borderWidth: 0,
    display: "block",
    backgroundColor: "transparent",
  },
  text: {
    fontSize: fonts.readingSize,
    lineHeight: fonts.readingLine,
    color: colors.text,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    maxWidth: "68ch",
  },
  link: {
    color: colors.accentText,
    textDecorationLine: "underline",
    textDecorationThickness: "from-font",
    textUnderlinePosition: "from-font",
  },
  blocked: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: space[2],
    marginBlockEnd: space[3],
    color: colors.textFaint,
    fontSize: fonts.captionSize,
    lineHeight: fonts.captionLine,
  },
});

function PlainText({ text }: { text: string }) {
  const content = useMemo(() => {
    const parts: React.ReactNode[] = [];
    let start = 0;
    for (const { index, label, href } of plainTextLinks(text)) {
      parts.push(text.slice(start, index));
      parts.push(
        <a
          key={index}
          href={href}
          dir="ltr"
          target={href.startsWith("mailto:") ? undefined : "_blank"}
          rel="noopener noreferrer"
          {...stylex.props(styles.link)}
        >
          {label}
        </a>,
      );
      start = index + label.length;
    }
    parts.push(text.slice(start));
    return parts;
  }, [text]);
  return <div dir="auto" {...stylex.props(styles.text)}>{content}</div>;
}

export function MessageBody({
  html,
  text,
  attachments,
  accountId,
  label,
  labelledBy,
  loadRemoteImages = true,
  theme = "system",
}: {
  html?: string;
  text?: string;
  attachments: Attachment[];
  /** Lets inline images that were not sent with the message be downloaded. */
  accountId?: string;
  /** Names the frame so it is not just "Email body" repeated down the thread. */
  label?: string;
  /** Id of the sender heading, so the frame carries its speaker's name. */
  labelledBy?: string;
  loadRemoteImages?: boolean;
  theme?: ThemePreference;
}) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(0);
  const [loadOnce, setLoadOnce] = useState(false);
  const [cidMap, setCidMap] = useState<Record<string, string>>({});
  const sources = useMemo(
    () => attachments.filter((file) => isShownInBody(file, html)),
    [attachments, html],
  );
  // Preserve pending requests and blob URLs across equivalent server snapshots.
  const [images, setImages] = useState(sources);
  if (!sameInlineImages(images, sources)) setImages(sources);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const map: Record<string, string> = {};
    const urls: string[] = [];
    for (const attachment of images) {
      if (!attachment.contentId) continue;
      if (!attachment.content) {
        const { contentId, id, filename, mimeType } = attachment;
        if (!accountId || !mimeType.startsWith("image/")) continue;
        const params = new URLSearchParams({ account: accountId, filename });
        void fetch(`/api/mail/attachments/${encodeURIComponent(id)}?${params}`, {
          signal: controller.signal,
        })
          .then((response) => (response.ok ? response.blob() : null))
          .then((blob) => {
            if (!active || !blob) return;
            const url = URL.createObjectURL(blob);
            urls.push(url);
            map[contentId] = url;
            setCidMap({ ...map });
          })
          .catch(() => null);
        continue;
      }
      const blob = new Blob([attachment.content as BlobPart], {
        type: attachment.mimeType,
      });
      const url = URL.createObjectURL(blob);
      urls.push(url);
      map[attachment.contentId] = url;
    }
    queueMicrotask(() => {
      if (active) setCidMap({ ...map });
    });
    return () => {
      active = false;
      controller.abort();
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, [accountId, images]);

  const rendered = useMemo(() => {
    if (!html) return { srcDoc: "", blockedRemoteImages: false };
    const withCid = rewriteCidImages(html, cidMap);
    const allowRemoteImages = loadRemoteImages || loadOnce;
    const clean = sanitizeEmailHtml(withCid, allowRemoteImages);
    return {
      srcDoc: wrapEmailDocument(clean.html, allowRemoteImages, theme),
      blockedRemoteImages: clean.blockedRemoteImages,
    };
  }, [cidMap, html, loadOnce, loadRemoteImages, theme]);

  useEffect(() => {
    const frame = iframeRef.current;
    if (!frame) return;
    const inner = new ResizeObserver(fit);
    let observing = false;

    function fit() {
      const doc = frame?.contentDocument;
      if (!doc?.body) return;
      // Take the taller of the two: body can under-report when a child's margin
      // escapes it, and the root can over-report once the frame has been sized.
      setHeight(Math.max(doc.documentElement.scrollHeight, doc.body.scrollHeight));
      if (!observing) {
        inner.observe(doc.body);
        observing = true;
      }
    }

    // The inner observer cannot see a reflow caused by the frame getting
    // narrower, because the frame's own height is what it is watching. Watch
    // the width from this side and re-measure, ignoring our own height writes.
    let lastWidth = frame.clientWidth;
    const outer = new ResizeObserver(() => {
      if (frame.clientWidth === lastWidth) return;
      lastWidth = frame.clientWidth;
      fit();
    });
    outer.observe(frame);

    frame.addEventListener("load", fit);
    const t = window.setTimeout(fit, 50);
    // Late web fonts and decoded images both reflow the body after load.
    void frame.contentDocument?.fonts?.ready.then(fit).catch(() => {});
    return () => {
      frame.removeEventListener("load", fit);
      inner.disconnect();
      outer.disconnect();
      window.clearTimeout(t);
    };
  }, [rendered.srcDoc]);

  if (!html && text) {
    return <PlainText text={text} />;
  }

  if (!html) return null;

  return (
    <>
      {rendered.blockedRemoteImages ? (
        <div {...stylex.props(styles.blocked)}>
          Remote images are hidden to reduce tracking.
          <Button type="button" variant="ghost" onClick={() => setLoadOnce(true)}>
            Load images
          </Button>
        </div>
      ) : null}
      <iframe
        ref={iframeRef}
        title={label ?? "Email body"}
        aria-labelledby={labelledBy}
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        srcDoc={rendered.srcDoc}
        {...stylex.props(styles.frame)}
        style={{ height, colorScheme: theme === "system" ? "light dark" : theme }}
      />
    </>
  );
}
