"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { startNewMailWatcher } from "@/lib/mail/new-mail-watcher";
import { useNotificationSetting } from "@/lib/mail/notification-setting";
import { mailFolderHref, mailThreadHref } from "@/lib/mail/routes";
import { attachTitleBadge } from "@/lib/mail/title-badge";
import type { FolderCounts } from "@/lib/mail/types";

/** Shows unread Inbox mail in the tab title and in desktop notifications. */
export function NewMailAwareness({
  userId,
  accountId,
  folderCounts,
}: {
  userId: string;
  accountId: string;
  folderCounts: FolderCounts;
}) {
  const router = useRouter();
  const { session } = useNotificationSetting();
  const badge = useRef<ReturnType<typeof attachTitleBadge> | null>(null);
  const latestCounts = useRef(folderCounts);
  // A background check is newer than the last render, but only until the next
  // server refresh delivers new counts.
  const [checked, setChecked] = useState<{
    source: FolderCounts;
    unread: number;
  } | null>(null);
  const unread =
    checked?.source === folderCounts ? checked.unread : folderCounts.inbox;

  useEffect(() => {
    const attached = attachTitleBadge();
    badge.current = attached;
    return () => {
      attached.stop();
      badge.current = null;
    };
  }, []);

  // `folderCounts` is new after every refresh, which also reapplies the badge
  // to a title that was streamed in after the page loaded.
  useEffect(() => {
    latestCounts.current = folderCounts;
    badge.current?.setCount(unread);
  }, [folderCounts, unread]);

  useEffect(() => {
    if (!session) return;
    return startNewMailWatcher({
      userId,
      accountId,
      session,
      onUnread: (count) =>
        setChecked({ source: latestCounts.current, unread: count }),
      onOpen: (threadId) =>
        router.push(
          threadId
            ? mailThreadHref("inbox", threadId, undefined, accountId)
            : mailFolderHref("inbox", undefined, accountId),
        ),
    });
  }, [accountId, router, session, userId]);

  return null;
}
