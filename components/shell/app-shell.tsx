"use client";

import Link from "next/link";
import {
  Activity,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import * as stylex from "@stylexjs/stylex";
import { authClient } from "@/lib/auth-client";
import { AccountSessionsProvider } from "@/components/auth/account-sessions";
import { Button } from "@/components/ui/button";
import { Icons } from "@/components/ui/icons";
import { SyncThemePreference } from "@/components/ui/theme-transitions";
import { ShortcutReferenceDialog } from "@/components/settings/shortcut-reference-dialog";
import { ThreadList } from "@/components/mail/thread-list";
import { ThreadView, type ReplyMode } from "@/components/mail/thread-view";
import { PendingSendRow } from "@/components/mail/pending-send";
import { removeDraft } from "@/lib/mail/draft-client";
import { ListToolbar } from "@/components/mail/list-toolbar";
import { ThreadToolbar } from "@/components/mail/thread-toolbar";
import { ThreadNotices } from "@/components/mail/thread-notices";
import { MailFolderLoading, MailThreadLoading } from "@/components/mail/loading-state";
import { FolderMark } from "@/components/mail/folder-mark";
import { ThreadDragProvider } from "@/components/mail/thread-drag";
import type {
  ComposeInput,
  DomainSetup,
  MailAccount,
  MailCollection,
  MailViewId,
  Thread,
  ThreadDetail,
  ThreadListPage,
  ThreadListQuery,
} from "@/lib/mail/types";
import { PAGE_SIZE } from "@/lib/mail/list-query";
import {
  emptyComposeInput,
} from "@/lib/mail/composer-footer";
import {
  actionDestination,
  applyRecentChangesToThread,
  applyRecentThreadChanges,
  beginMailboxRequest,
  confirmMailboxRefresh,
  hasNewerActivity,
  isOlderSnapshot,
  keepListAge,
  overlapsSave,
  pendingUnreadCounts,
  subscribeThreadChanges,
  threadChangesVersion,
  threadFolder,
} from "@/lib/mail/thread-state";
import {
  createThreadActions,
  type ThreadActionRequest,
} from "@/lib/mail/thread-actions";
import {
  mergeThreadPages,
  rowsPushedOffPage,
  threadAfterMove,
  threadNeighbours,
  threadPageSignature,
} from "@/lib/mail/thread-pages";
import { useMailboxRefresh } from "@/lib/mail/use-mailbox-refresh";
import type { FolderCounts } from "@/lib/mail/folder-counts";
import { defaultSenderEmail, ownAddressList } from "@/lib/mail/identity";
import {
  enabledKeybindMatchesEvent,
  formatKeyCombo,
  keybindMatchesEvent,
} from "@/lib/mail/keybinds";
import {
  collectThreadSelectionTargets,
  type ThreadBulkAction,
  type ThreadBulkActionResult,
  type ThreadSelectionTargets,
} from "@/lib/mail/thread-selection";
import type { ThreadDropTarget } from "@/lib/mail/thread-drag";
import { threadQueryFromSearch, threadQueryToSearch } from "@/lib/mail/query-params";
import {
  folderTitle,
  collectionViewId,
  collectionIdFromView,
  mailFolderHref,
  mailRouteFromPathname,
  mailSettingsHref,
  mailThreadHref,
  canMoveThread,
  canMoveToInbox,
  mailFolderIds,
} from "@/lib/mail/routes";
import {
  ensureWorkspaceTab,
  mergeWorkspaceTabs,
  parseWorkspaceTabs,
  pinSettingsWorkspaceTab,
  reorderWorkspaceTabs,
  serializeWorkspaceTabs,
  type WorkspaceTab,
  type WorkspaceTabDropEdge,
} from "@/lib/mail/workspace-tabs";
import type { SessionUser } from "@/lib/session";
import type { UserPreferences } from "@/lib/preferences";
import { userPreferencesStore } from "@/lib/user-preferences-store";
import { usePendingSend, type PendingSend } from "@/lib/mail/use-pending-send";
import { colors, elevation, fonts, radius, space } from "@/theme/tokens.stylex";
import { MobileNav } from "./mobile-nav";
import { PaneHeader } from "./pane-header";
import { mailFoldersForAccount, Sidebar } from "./sidebar";
import { StandaloneComposer } from "./standalone-composer";
import {
  WorkspaceTabs,
  type WorkspaceTabEdge,
} from "./workspace-tabs";

const FOLDER_TAB_ID = "folder";
const SETTINGS_TAB_ID = "settings";
const EMPTY_THREAD_SELECTION: ReadonlySet<string> = new Set();

const styles = stylex.create({
  shell: {
    display: "flex",
    height: "100vh",
    backgroundColor: colors.shell,
    overflow: "hidden",
    paddingInline: space[2],
    paddingBottom: space[2],
    gap: space[1],
    "@media (max-width: 640px)": {
      paddingInline: 0,
      paddingBottom: 0,
    },
  },
  main: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
  },
  pane: {
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 0,
    boxShadow: elevation.panel,
    position: "relative",
    overflow: "hidden",
    "@media (max-width: 640px)": {
      borderRadius: 0,
      boxShadow: "none",
    },
  },
  paneFlushStart: {
    "@media (min-width: 641px)": {
      borderStartStartRadius: 0,
    },
  },
  reader: {
    flex: 1,
    minHeight: 0,
    overflow: "auto",
    paddingInline: space[4],
    paddingBlockStart: space[4],
    paddingBlockEnd: `calc(${space[4]} + var(--thread-notices, 0px))`,
    display: "flex",
    flexDirection: "column",
    gap: 0,
  },
  readerList: {
    flex: 1,
    minHeight: 0,
    overflow: "auto",
    paddingBlockEnd: "var(--thread-notices, 0px)",
  },
  /* Lets the last lines scroll clear of the notices that cover them. */
  noticeSpace: (height: number) => ({ "--thread-notices": `${height}px` }),
  empty: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: space[1],
    color: colors.textFaint,
    fontSize: fonts.uiSize,
    textAlign: "center",
    padding: space[6],
  },
  emptyTitle: {
    fontWeight: 500,
    color: colors.textMuted,
  },
  emptyHint: {
    fontSize: fonts.captionSize,
    color: colors.textFaint,
  },
  action: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    height: 32,
    marginTop: space[3],
    paddingInlineStart: 10,
    paddingInlineEnd: 12,
    borderRadius: radius.lg,
    color: colors.surface,
    backgroundColor: colors.text,
    fontSize: fonts.uiSize,
    lineHeight: fonts.uiLine,
    fontWeight: 500,
    textDecoration: "none",
    ":active": { transform: "scale(0.96)" },
    "@media (prefers-reduced-motion: no-preference)": {
      transitionProperty: "transform, opacity",
      transitionDuration: "150ms",
      transitionTimingFunction: "ease-out",
    },
    "@media (hover: hover)": {
      ":hover": { opacity: 0.88 },
    },
  },
});

type MailShellContextValue = {
  account: MailAccount;
  sessionUser: SessionUser;
  userEmail: string;
  /** Every address that counts as "me": mailbox, login identity, domain mailbox. */
  ownEmails: string[];
  userName: string;
  demoMode: boolean;
  preferences: UserPreferences;
  collections: MailCollection[];
  updatePreferences: (preferences: UserPreferences) => void;
  updateUser: (user: SessionUser) => void;
  domain: DomainSetup | null;
  setDomain: (domain: DomainSetup | null) => void;
  pending: PendingSend[];
  recalled: PendingSend | null;
  clearRecalled: () => void;
  sending: boolean;
  compose: () => void;
  openDraft: (draft: ComposeInput) => void;
  threadComposeIntent: { threadId: string; mode: "reply" | "forward" } | null;
  openThreadComposer: (threadId: string, mode: "reply" | "forward") => void;
  clearThreadComposeIntent: () => void;
  registerView: (tab: WorkspaceTab) => void;
  navigatePane: (href: string, method?: "push" | "replace") => void;
  folderScroll: Map<string, number>;
  /** Applies an action at once, saves it, and offers Undo or Try again. */
  runThreadAction: (
    request: Omit<ThreadActionRequest, "accountId" | "folderName">,
  ) => Promise<ThreadBulkActionResult>;
  /** Deletes a draft. Resolves to false, with an error shown, if that failed. */
  deleteDraft: (draftId: string) => Promise<boolean>;
  recallSend: (id: string) => void;
  sendPendingNow: (id: string) => void;
  settlePendingSend: (id: string) => void;
  sendCompose: (input: ComposeInput, files?: File[]) => Promise<string | null>;
  rememberFolderPage: (
    folder: MailViewId,
    queryString: string,
    page: ThreadListPage,
  ) => void;
  getFolderPage: (
    folder: MailViewId,
    queryString: string,
  ) => ThreadListPage | null;
};

const MailShellContext = createContext<MailShellContextValue | null>(null);
const WORKSPACE_TABS_CHANGE_EVENT = "redakt:workspace-tabs-change";
const EMPTY_WORKSPACE_TABS = "[]";
const EMPTY_THREADS: Thread[] = [];
const workspaceTabsFallback = new Map<string, string>();

type WorkspaceTabsChangeDetail = {
  key: string;
  serialized: string;
};

function persistWorkspaceTabs(key: string, tabs: WorkspaceTab[]) {
  const serialized = serializeWorkspaceTabs(tabs);
  workspaceTabsFallback.set(key, serialized);
  try {
    window.localStorage.setItem(key, serialized);
  } catch {
    // Keep navigation usable even when storage is full or unavailable.
  }
  window.dispatchEvent(
    new CustomEvent<WorkspaceTabsChangeDetail>(WORKSPACE_TABS_CHANGE_EVENT, {
      detail: { key, serialized },
    }),
  );
}

function workspaceTabsSnapshot(key: string) {
  if (typeof window === "undefined") return EMPTY_WORKSPACE_TABS;
  try {
    const serialized = window.localStorage.getItem(key);
    if (serialized !== null) {
      workspaceTabsFallback.set(key, serialized);
      return serialized;
    }
  } catch {
    // Fall back to this page's last in-memory snapshot.
  }
  return workspaceTabsFallback.get(key) ?? EMPTY_WORKSPACE_TABS;
}

function subscribeWorkspaceTabs(key: string, listener: () => void) {
  const syncTabs = (event: Event) => {
    const detail = (event as CustomEvent<WorkspaceTabsChangeDetail>).detail;
    if (detail?.key === key) listener();
  };
  const syncStorage = (event: StorageEvent) => {
    if (event.key === key) listener();
  };
  window.addEventListener(WORKSPACE_TABS_CHANGE_EVENT, syncTabs);
  window.addEventListener("storage", syncStorage);
  return () => {
    window.removeEventListener(WORKSPACE_TABS_CHANGE_EVENT, syncTabs);
    window.removeEventListener("storage", syncStorage);
  };
}

function useWorkspaceTabs(key: string) {
  const subscribe = useCallback(
    (listener: () => void) => subscribeWorkspaceTabs(key, listener),
    [key],
  );
  const getSnapshot = useCallback(() => workspaceTabsSnapshot(key), [key]);
  const serialized = useSyncExternalStore(
    subscribe,
    getSnapshot,
    () => EMPTY_WORKSPACE_TABS,
  );
  const tabs = useMemo(
    () => pinSettingsWorkspaceTab(parseWorkspaceTabs(serialized)),
    [serialized],
  );
  const setTabs = useCallback(
    (
      update:
        | WorkspaceTab[]
        | ((current: WorkspaceTab[]) => WorkspaceTab[]),
    ) => {
      const current = pinSettingsWorkspaceTab(
        parseWorkspaceTabs(workspaceTabsSnapshot(key)),
      );
      const next = typeof update === "function" ? update(current) : update;
      if (serializeWorkspaceTabs(current) === serializeWorkspaceTabs(next)) return;
      persistWorkspaceTabs(key, next);
    },
    [key],
  );
  return [tabs, setTabs] as const;
}

function AppShellProviders({
  accountUser,
  demoMode,
  mail,
  children,
}: {
  accountUser: SessionUser;
  demoMode: boolean;
  mail: MailShellContextValue;
  children: React.ReactNode;
}) {
  return (
    <AccountSessionsProvider currentUser={accountUser} demoMode={demoMode}>
      <MailShellContext.Provider value={mail}>
        <ThreadDragProvider>{children}</ThreadDragProvider>
      </MailShellContext.Provider>
    </AccountSessionsProvider>
  );
}

export function useMailShell() {
  const context = useContext(MailShellContext);
  if (!context) throw new Error("Mail routes must render inside AppShell");
  return context;
}

function composeFields(input: ComposeInput) {
  const form = new FormData();
  if (input.from) form.set("from", input.from);
  form.set("to", input.to);
  form.set("cc", input.cc ?? "");
  form.set("bcc", input.bcc ?? "");
  form.set("subject", input.subject);
  form.set("text", input.text);
  if (input.html) form.set("html", input.html);
  if (input.inReplyTo) form.set("inReplyTo", input.inReplyTo);
  if (input.threadId) form.set("threadId", input.threadId);
  if (input.forwardOf) form.set("forwardOf", input.forwardOf);
  if (input.draftId) form.set("draftId", input.draftId);
  if (input.sendId) form.set("sendId", input.sendId);
  return form;
}

function composeBody(input: ComposeInput, files: File[], accountId: string) {
  const form = composeFields(input);
  if (files.length === 0) return form;
  return uploadComposeAttachments(files, accountId).then((uploadIds) => {
    form.set("attachmentUploadIds", uploadIds.join(","));
    return form;
  });
}

async function uploadComposeAttachments(files: File[], accountId: string) {
  const chunkSize = 1024 * 1024;
  const uploadIds: string[] = [];
  for (const file of files) {
    const uploadId = crypto.randomUUID();
    uploadIds.push(uploadId);
    for (let offset = 0, chunk = 0; offset < file.size || (file.size === 0 && chunk === 0); offset += chunkSize, chunk += 1) {
      const response = await fetch(
        `/api/mail/attachment-uploads?account=${encodeURIComponent(accountId)}&upload=${uploadId}&chunk=${chunk}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream",
            "X-File-Name": encodeURIComponent(file.name),
            "X-File-Type": file.type || "application/octet-stream",
            "X-File-Size": String(file.size),
          },
          body: file.slice(offset, Math.min(file.size, offset + chunkSize)),
        },
      );
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? `Unable to upload ${file.name}.`);
      }
      if (file.size === 0) break;
    }
  }
  return uploadIds;
}

/** Rerenders whenever a recent thread change is added, saved or rolled back. */
function useThreadChanges() {
  return useSyncExternalStore(
    subscribeThreadChanges,
    threadChangesVersion,
    () => 0,
  );
}

/** Hidden routes stay mounted, so the first heading may not be on screen. */
function focusRouteHeading() {
  for (const heading of document.querySelectorAll<HTMLElement>("#main h1")) {
    if (heading.getClientRects().length === 0) continue;
    heading.focus({ preventScroll: true });
    return;
  }
}

function threadTabId(accountId: string, threadId: string) {
  return `thread:${accountId}:${threadId}`;
}

function folderPageCacheKey(folder: MailViewId, queryString: string) {
  return `${folder}:${queryString}`;
}

export function AppShell({
  user,
  account,
  initialDomain,
  folderCounts,
  collections,
  initialPreferences,
  demoMode,
  children,
}: {
  user: SessionUser;
  account: MailAccount;
  initialDomain: DomainSetup | null;
  folderCounts: FolderCounts;
  collections: MailCollection[];
  initialPreferences: UserPreferences;
  demoMode: boolean;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const currentHref = pathname + (searchParams.size ? `?${searchParams}` : "");
  const [destination, setDestination] = useState<string | null>(null);
  const [navigating, startNavigation] = useTransition();
  const [threadComposeIntent, setThreadComposeIntent] = useState<{
    threadId: string;
    mode: "reply" | "forward";
  } | null>(null);
  // Next takes over as soon as it commits the URL, even if its page is still streaming.
  const pendingHref = navigating && destination !== currentHref ? destination : null;
  const panePath = pendingHref?.split("?")[0] ?? pathname;
  const route = useMemo(() => mailRouteFromPathname(panePath), [panePath]);
  const navigatePane = useCallback((href: string, method: "push" | "replace" = "push") => {
    const target = mailRouteFromPathname(href.split("?")[0]);
    setThreadComposeIntent((current) =>
      target?.kind === "thread" && current?.threadId === target.threadId ? current : null,
    );
    setDestination(target?.kind === "folder" || target?.kind === "thread" ? href : null);
    startNavigation(() => router[method](href, { scroll: false }));
  }, [router]);
  useEffect(() => {
    const cancelPreview = () => {
      setThreadComposeIntent(null);
      setDestination(null);
    };
    window.addEventListener("popstate", cancelPreview);
    return () => window.removeEventListener("popstate", cancelPreview);
  }, []);
  const routeFolder =
    route?.kind === "folder" || route?.kind === "thread" ? route.folder : null;
  const tabStorageKey = `redakt:workspace-tabs:v2:${encodeURIComponent(user.id)}:${encodeURIComponent(account.id)}`;
  const [tabs, setTabs] = useWorkspaceTabs(tabStorageKey);
  const [activeUser, setActiveUser] = useState(user);
  const subscribePreferences = useCallback(
    (listener: () => void) =>
      userPreferencesStore.subscribe(user.id, listener),
    [user.id],
  );
  const getPreferencesSnapshot = useCallback(
    () => userPreferencesStore.getSnapshot(user.id, initialPreferences),
    [initialPreferences, user.id],
  );
  const preferences = useSyncExternalStore(
    subscribePreferences,
    getPreferencesSnapshot,
    () => initialPreferences,
  );
  const setPreferences = useCallback(
    (next: UserPreferences) => userPreferencesStore.set(user.id, next),
    [user.id],
  );
  const [activeTabEdge, setActiveTabEdge] = useState<WorkspaceTabEdge>(null);
  const [domain, setDomain] = useState<DomainSetup | null>(initialDomain);
  const [composeOpen, setComposeOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [composerDraft, setComposerDraft] = useState<ComposeInput | null>(null);
  const [composerSession, setComposerSession] = useState(0);
  const [recalled, setRecalled] = useState<PendingSend | null>(null);
  const threadChanges = useThreadChanges();
  const refreshMailbox = useMailboxRefresh();
  const [threadActions] = useState(() =>
    createThreadActions({ onSettled: refreshMailbox }),
  );
  const threadActionState = useSyncExternalStore(
    threadActions.subscribe,
    threadActions.getState,
    threadActions.getState,
  );
  // Counts requested while a change was being saved may or may not include it.
  // Keep the previous ones, corrected for recent changes, until newer ones come.
  const [unreadCounts, setUnreadCounts] = useState({ folderCounts, collections });
  if (
    unreadCounts.folderCounts !== folderCounts &&
    !isOlderSnapshot(folderCounts, unreadCounts.folderCounts) &&
    !overlapsSave(account.id, folderCounts)
  ) {
    confirmMailboxRefresh(account.id, folderCounts);
    setUnreadCounts({ folderCounts, collections });
  }
  const folderPages = useRef(new Map<string, ThreadListPage>());
  const [folderScroll] = useState(() => new Map<string, number>());
  const previousPath = useRef(pathname);

  const rememberFolderPage = useCallback(
    (folder: MailViewId, queryString: string, page: ThreadListPage) => {
      folderPages.current.set(folderPageCacheKey(folder, queryString), page);
    },
    [],
  );
  const getFolderPage = useCallback(
    (folder: MailViewId, queryString: string) =>
      folderPages.current.get(folderPageCacheKey(folder, queryString)) ?? null,
    [],
  );

  const folder = routeFolder ?? "inbox";
  const paneQuery = useMemo(
    () => threadQueryFromSearch(pendingHref
      ? new URLSearchParams(pendingHref.split("?")[1])
      : searchParams),
    [pendingHref, searchParams],
  );
  const folderHref = mailFolderHref(folder, paneQuery, account.id);

  const activeCollection = collections.find(
    (collection) => collection.id === collectionIdFromView(folder),
  );
  const folderTab = useMemo<WorkspaceTab>(
    () => ({
      id: FOLDER_TAB_ID,
      kind: "folder",
      title: folderTitle(folder, collections),
      href: folderHref,
    }),
    [collections, folder, folderHref],
  );

  const fallbackRouteTab = useMemo<WorkspaceTab | null>(() => {
    if (route?.kind === "thread") {
      return {
        id: threadTabId(account.id, route.threadId),
        kind: "thread",
        title: "Conversation",
        threadId: route.threadId,
        href: pendingHref ?? currentHref,
      };
    }
    if (route?.kind === "settings") {
      return {
        id: SETTINGS_TAB_ID,
        kind: "settings",
        title: "Settings",
        href: pathname,
      };
    }
    return null;
  }, [account.id, currentHref, pathname, pendingHref, route]);

  const visibleTabs = useMemo(() => {
    const routeTabs = pinSettingsWorkspaceTab(
      ensureWorkspaceTab(tabs, fallbackRouteTab),
    );
    return [folderTab, ...routeTabs];
  }, [fallbackRouteTab, folderTab, tabs]);

  const activeId =
    route?.kind === "thread"
      ? threadTabId(account.id, route.threadId)
      : route?.kind === "settings"
        ? SETTINGS_TAB_ID
        : FOLDER_TAB_ID;

  const { visibleFolderCounts, visibleCollections } = useMemo(() => {
    void threadChanges;
    const changed = pendingUnreadCounts(account.id, unreadCounts.folderCounts);
    const unreadOf = new Map(
      unreadCounts.collections.map((item) => [item.id, item.unread ?? 0]),
    );
    return {
      visibleFolderCounts: Object.fromEntries(
        mailFolderIds.map((id) => [
          id,
          Math.max(0, unreadCounts.folderCounts[id] + (changed[id] ?? 0)),
        ]),
      ) as FolderCounts,
      visibleCollections: collections.map((item) => ({
        ...item,
        unread: Math.max(
          0,
          (unreadOf.get(item.id) ?? item.unread ?? 0) +
            (changed[collectionViewId(item.id)] ?? 0),
        ),
      })),
    };
  }, [account.id, collections, threadChanges, unreadCounts]);

  const ownEmails = useMemo(
    () => ownAddressList(account.email, activeUser.email, domain?.mailbox),
    [account.email, activeUser.email, domain?.mailbox],
  );

  const runThreadAction = useCallback(
    (request: Omit<ThreadActionRequest, "accountId" | "folderName">) =>
      threadActions.run({
        ...request,
        accountId: account.id,
        folderName: (view) => folderTitle(view as MailViewId, collections),
      }),
    [account.id, collections, threadActions],
  );

  const deleteDraft = useCallback(
    async (draftId: string) => {
      const remove = async (): Promise<boolean> => {
        try {
          await removeDraft(account.id, draftId);
        } catch {
          threadActions.fail({ kind: "deleteDraft", threads: [{}], retry: remove });
          return false;
        }
        refreshMailbox();
        return true;
      };
      return remove();
    },
    [account.id, refreshMailbox, threadActions],
  );

  const undoThreadAction = useCallback(() => {
    // The button that was pressed is about to disappear.
    focusRouteHeading();
    void threadActions.undo();
  }, [threadActions]);

  const registerView = useCallback((tab: WorkspaceTab) => {
    if (tab.kind === "folder") return;
    setTabs((current) => {
      const index = current.findIndex((item) => item.id === tab.id);
      if (index === -1) {
        return pinSettingsWorkspaceTab(mergeWorkspaceTabs(current, [tab]));
      }
      const existing = current[index];
      if (
        existing.title === tab.title &&
        existing.href === tab.href &&
        existing.kind === tab.kind &&
        existing.unread === tab.unread
      ) {
        return current;
      }
      return current.map((item) => (item.id === tab.id ? tab : item));
    });
  }, [setTabs]);

  useEffect(() => {
    if (previousPath.current === pathname) return;
    previousPath.current = pathname;
    let focusFrame = 0;
    const routeFrame = requestAnimationFrame(() => {
      focusFrame = requestAnimationFrame(focusRouteHeading);
    });
    return () => {
      cancelAnimationFrame(routeFrame);
      cancelAnimationFrame(focusFrame);
    };
  }, [pathname]);

  const {
    pending,
    queue: queueSend,
    undo: undoSend,
    sendNow: sendPendingNow,
    settle: settlePendingSend,
  } = usePendingSend({
    endpoint: `/api/mail/send?account=${encodeURIComponent(account.id)}`,
    buildBody: (input, files) => composeBody(input, files, account.id),
    onDelivered: async (item) => {
      if (item.input.inReplyTo) {
        refreshMailbox();
        return;
      }
      if (pathname === mailFolderHref("sent", undefined, account.id)) {
        refreshMailbox();
      } else {
        router.push(mailFolderHref("sent", undefined, account.id));
        refreshMailbox();
      }
    },
  });

  const compose = useCallback(() => {
    setComposerDraft(null);
    setComposerSession((current) => current + 1);
    setComposeOpen(true);
  }, []);

  const toggleTheme = useCallback(() => {
    const previousTheme = preferences.theme;
    const dark =
      previousTheme === "dark" ||
      (previousTheme === "system" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches);
    const theme = dark ? "light" : "dark";
    setPreferences({ ...preferences, theme });
    void fetch("/api/settings/preferences", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ theme }),
    }).then((response) => {
      if (response.ok) return;
      setPreferences(preferences);
    }).catch(() => {
      setPreferences(preferences);
    });
  }, [preferences, setPreferences]);

  const openDraft = useCallback((draft: ComposeInput) => {
    setComposerDraft(draft);
    setComposerSession((current) => current + 1);
    setComposeOpen(true);
  }, []);

  const openThreadComposer = useCallback(
    (threadId: string, mode: "reply" | "forward") => {
      setThreadComposeIntent({ threadId, mode });
    },
    [],
  );
  const clearThreadComposeIntent = useCallback(
    () => setThreadComposeIntent(null),
    [],
  );

  const signOut = useCallback(async () => {
    if (demoMode) await fetch("/api/auth/demo", { method: "DELETE" });
    else await authClient.signOut();
    router.replace("/");
    router.refresh();
  }, [demoMode, router]);

  const sendCompose = useCallback(
    async (input: ComposeInput, files: File[] = []) => {
      if (!input.to.trim()) return "Add a recipient.";
      setRecalled(null);
      queueSend(input, files);
      setComposeOpen(false);
      return null;
    },
    [queueSend],
  );

  const recallSend = useCallback(
    (id: string) => {
      const item = undoSend(id);
      if (!item) return;
      setRecalled(item);
      if (!item.input.inReplyTo) {
        setComposerDraft(item.input);
        setComposerSession((current) => current + 1);
        setComposeOpen(true);
      }
    },
    [undoSend],
  );

  const clearRecalled = useCallback(() => setRecalled(null), []);

  const closeTabs = useCallback(
    (ids: string[]) => {
      const closing = new Set(ids.filter((id) => id !== FOLDER_TAB_ID));
      if (closing.size === 0) return;

      const activeIndex = visibleTabs.findIndex((tab) => tab.id === activeId);
      const nextTab = visibleTabs
        .slice(activeIndex + 1)
        .find((tab) => !closing.has(tab.id));
      const previousTab = visibleTabs
        .slice(0, Math.max(0, activeIndex))
        .toReversed()
        .find((tab) => !closing.has(tab.id));

      setTabs((current) => current.filter((tab) => !closing.has(tab.id)));
      if (closing.has(activeId)) {
        const target = nextTab ?? previousTab ?? folderTab;
        navigatePane(target.href, pendingHref ? "replace" : "push");
      }
    },
    [activeId, folderTab, navigatePane, pendingHref, setTabs, visibleTabs],
  );

  const reorderTabs = useCallback(
    (sourceId: string, targetId: string, edge: WorkspaceTabDropEdge) => {
      setTabs((current) =>
        pinSettingsWorkspaceTab(
          reorderWorkspaceTabs(current, sourceId, targetId, edge),
        ),
      );
    },
    [setTabs],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const keybinds = preferences.keybinds;
      if (keybindMatchesEvent(event, keybinds.openSettings)) {
        event.preventDefault();
        router.push(mailSettingsHref("account"));
        return;
      }
      if (
        keybindMatchesEvent(event, keybinds.showShortcuts) &&
        !isTyping(event)
      ) {
        event.preventDefault();
        setShortcutsOpen((current) => !current);
        return;
      }
      if (
        preferences.singleKeyShortcuts &&
        !isTyping(event) &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        /^(Digit|Numpad)[1-9]$/.test(event.code)
      ) {
        const index = Number(event.code.slice(-1)) - 1;
        const destination = mailFoldersForAccount(account)[index];
        if (destination) {
          event.preventDefault();
          router.push(mailFolderHref(destination.id, undefined, account.id));
        }
        return;
      }
      if (
        enabledKeybindMatchesEvent(
          event,
          keybinds.closeTab,
          preferences.singleKeyShortcuts,
        ) &&
        !isTyping(event) &&
        activeId !== FOLDER_TAB_ID
      ) {
        event.preventDefault();
        closeTabs([activeId]);
        return;
      }
      if (
        enabledKeybindMatchesEvent(
          event,
          keybinds.newEmail,
          preferences.singleKeyShortcuts,
        ) &&
        !isTyping(event)
      ) {
        event.preventDefault();
        compose();
        return;
      }
      if (
        enabledKeybindMatchesEvent(
          event,
          keybinds.newFolder,
          preferences.singleKeyShortcuts,
        ) &&
        !isTyping(event)
      ) {
        event.preventDefault();
        window.dispatchEvent(new Event("redakt:create-folder"));
        return;
      }
      if (
        enabledKeybindMatchesEvent(
          event,
          keybinds.toggleTheme,
          preferences.singleKeyShortcuts,
        ) &&
        !isTyping(event)
      ) {
        event.preventDefault();
        toggleTheme();
        return;
      }
      if (
        (enabledKeybindMatchesEvent(
          event,
          keybinds.prevTab,
          preferences.singleKeyShortcuts,
        ) ||
          enabledKeybindMatchesEvent(
            event,
            keybinds.nextTab,
            preferences.singleKeyShortcuts,
          )) &&
        !isTyping(event)
      ) {
        const idx = visibleTabs.findIndex((tab) => tab.id === activeId);
        const target = keybindMatchesEvent(event, keybinds.prevTab)
          ? visibleTabs[idx - 1]
          : visibleTabs[idx + 1];
        if (target) {
          event.preventDefault();
          navigatePane(target.href);
        }
        return;
      }
      if (
        enabledKeybindMatchesEvent(
          event,
          keybinds.undo,
          preferences.singleKeyShortcuts,
        ) &&
        !isTyping(event) &&
        threadActions.canUndo()
      ) {
        event.preventDefault();
        undoThreadAction();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    account,
    activeId,
    closeTabs,
    compose,
    navigatePane,
    preferences.keybinds,
    preferences.singleKeyShortcuts,
    router,
    threadActions,
    toggleTheme,
    undoThreadAction,
    visibleTabs,
  ]);

  const context = useMemo<MailShellContextValue>(
    () => ({
      account,
      sessionUser: activeUser,
      userEmail: account.email,
      ownEmails,
      userName:
        activeUser.name,
      demoMode,
      preferences,
      collections,
      updatePreferences: setPreferences,
      updateUser: setActiveUser,
      domain,
      setDomain,
      pending,
      recalled,
      clearRecalled,
      sending: false,
      compose,
      openDraft,
      threadComposeIntent,
      openThreadComposer,
      clearThreadComposeIntent,
      registerView,
      runThreadAction,
      deleteDraft,
      recallSend,
      sendPendingNow,
      settlePendingSend,
      sendCompose,
      rememberFolderPage,
      getFolderPage,
      navigatePane,
      folderScroll,
    }),
    [
      activeUser,
      clearRecalled,
      clearThreadComposeIntent,
      compose,
      demoMode,
      openDraft,
      openThreadComposer,
      domain,
      pending,
      preferences,
      threadComposeIntent,
      collections,
      recalled,
      recallSend,
      registerView,
      setPreferences,
      runThreadAction,
      deleteDraft,
      sendPendingNow,
      settlePendingSend,
      sendCompose,
      rememberFolderPage,
      getFolderPage,
      navigatePane,
      folderScroll,
      account,
      ownEmails,
    ],
  );

  return (
    <AppShellProviders
      accountUser={activeUser}
      demoMode={demoMode}
      mail={context}
    >
      <SyncThemePreference preference={preferences.theme} />
      <ShortcutReferenceDialog
        open={shortcutsOpen}
        onOpenChange={setShortcutsOpen}
        keybinds={preferences.keybinds}
      />
      <div
        data-mail-shell=""
        data-density={preferences.density}
        {...stylex.props(styles.shell)}
      >
        <Sidebar
          account={account}
          folder={folder}
          folderCounts={visibleFolderCounts}
          collections={visibleCollections}
          onCompose={compose}
          onSignOut={signOut}
        />
        <main id="main" {...stylex.props(styles.main)}>
          <WorkspaceTabs
            tabs={visibleTabs}
            activeId={activeId}
            folderIcon={
              activeCollection?.kind === "label" ? (
                <Icons.tag size={13} />
              ) : activeCollection ? (
                <FolderMark
                  seed={activeCollection.id}
                  color={activeCollection.color}
                  icon={activeCollection.icon}
                  size="compact"
                />
              ) : undefined
            }
            leading={
              <MobileNav
                account={account}
                folder={folder}
                folderCounts={visibleFolderCounts}
                collections={visibleCollections}
                onCompose={compose}
                onSignOut={signOut}
              />
            }
            onClose={closeTabs}
            onNavigate={navigatePane}
            onReorder={reorderTabs}
            onCompose={compose}
            onActiveEdgeChange={setActiveTabEdge}
          />
          <div
            suppressHydrationWarning
            {...stylex.props(
              styles.pane,
              (visibleTabs[0]?.id === activeId ||
                activeTabEdge === "start" ||
                activeTabEdge === "both") &&
                styles.paneFlushStart,
              styles.noticeSpace(
                56 *
                  (Number(threadActionState.notice.visible) +
                    Number(Boolean(threadActionState.error))),
              ),
            )}
          >
            <Activity mode={pendingHref ? "hidden" : "visible"}>{children}</Activity>
            {pendingHref && route?.kind === "thread" ? (
              <MailThreadLoading onBack={() => navigatePane(folderHref, "replace")} />
            ) : pendingHref && route?.kind === "folder" ? (
              <FolderPending folder={folder} query={paneQuery} />
            ) : null}
            <ThreadNotices
              state={threadActionState}
              undoShortcut={
                preferences.singleKeyShortcuts
                  ? formatKeyCombo(preferences.keybinds.undo[0])
                  : undefined
              }
              onUndo={undoThreadAction}
              onRetry={() => {
                focusRouteHeading();
                void threadActions.retry();
              }}
              onDismissNotice={() => {
                focusRouteHeading();
                threadActions.dismissNotice();
              }}
              onDismissError={() => {
                focusRouteHeading();
                threadActions.dismissError();
              }}
            />
          </div>
        </main>
        <StandaloneComposer
          key={`${composerSession}:${composerDraft?.draftId ?? recalled?.id ?? "new"}:${preferences.includeRedaktFooter}`}
          accountId={account.id}
          senderEmail={defaultSenderEmail(
            account.email,
            preferences.defaultSenderAlias,
            activeUser.email,
          )}
          editableSender
          supportsDrafts={account.capabilities.includes("drafts")}
          open={composeOpen}
          sending={false}
          initial={
            composerDraft ??
            recalled?.input ??
            emptyComposeInput(preferences.includeRedaktFooter)
          }
          recalled={recalled?.input ?? null}
          onOpenChange={(next) => {
            if (!next) {
              setRecalled(null);
              setComposerDraft(null);
            }
            setComposeOpen(next);
          }}
          onSend={async (input, files) => {
            const error = await sendCompose(input, files);
            // A saved reply is sent, and can be undone, from its conversation.
            if (!error && input.inReplyTo && input.threadId) {
              router.push(
                mailThreadHref("inbox", input.threadId, undefined, account.id),
              );
            }
            return error;
          }}
        />
      </div>
    </AppShellProviders>
  );
}

export function MailFolderPending() {
  const route = mailRouteFromPathname(usePathname());
  const query = threadQueryFromSearch(useSearchParams());
  if (route?.kind === "thread") return <MailThreadPending />;
  return route?.kind === "folder" ? (
    <FolderPending folder={route.folder} query={query} />
  ) : <MailFolderLoading />;
}

export function MailThreadPending() {
  const route = mailRouteFromPathname(usePathname());
  const query = threadQueryFromSearch(useSearchParams());
  const { account, navigatePane } = useMailShell();
  return (
    <MailThreadLoading
      onBack={route?.kind === "thread" ? () =>
        navigatePane(mailFolderHref(route.folder, query, account.id), "replace")
      : undefined}
    />
  );
}

function FolderPending({ folder, query }: { folder: MailViewId; query: ThreadListQuery }) {
  const { collections, getFolderPage } = useMailShell();
  const search = threadQueryToSearch({ ...query, limit: undefined, offset: 0 }).toString();
  const page = getFolderPage(folder, search);
  // Reuse the rendered list snapshot while the server loads the authoritative page.
  return page ? (
    <FolderRoute
      key={folderPageCacheKey(folder, search)}
      folder={folder}
      title={folderTitle(folder, collections)}
      initialPage={page}
      query={query}
      preview
    />
  ) : <MailFolderLoading />;
}

export function FolderRoute({
  folder,
  title,
  initialPage,
  query,
  preview = false,
}: {
  folder: MailViewId;
  title: string;
  initialPage: ThreadListPage;
  query: ThreadListQuery;
  preview?: boolean;
}) {
  const router = useRouter();
  const { account, collections, runThreadAction } = useMailShell();
  const collection = collections.find(
    (item) => item.id === collectionIdFromView(folder),
  );
  const querySearch = query.q ?? "";
  const [searchState, setSearchState] = useState({
    query: querySearch,
    value: querySearch,
  });
  const selectionScope = `${account.id}:${folder}:${threadQueryToSearch(query)}`;
  const [selection, setSelection] = useState<{
    scope: string;
    ids: Set<string>;
  }>(() => ({ scope: selectionScope, ids: new Set() }));
  const initialSelectionTargets = useMemo(
    () => ({
      ...collectThreadSelectionTargets(initialPage.threads),
      items: initialPage.threads,
    }),
    [initialPage.threads],
  );
  const [selectionTargetState, setSelectionTargetState] = useState<{
    scope: string;
    targets: ThreadSelectionTargets<Thread>;
  }>(() => ({ scope: selectionScope, targets: initialSelectionTargets }));
  const [selectionResetKey, setSelectionResetKey] = useState(0);
  const bulkActionSequence = useRef(0);
  const [bulkActionState, setBulkActionState] = useState<{
    scope: string;
    id: number;
    status: string;
  }>(() => ({ scope: selectionScope, id: 0, status: "" }));
  const selectedThreadIds =
    selection.scope === selectionScope
      ? selection.ids
      : EMPTY_THREAD_SELECTION;
  const selectionTargets =
    selectionTargetState.scope === selectionScope
      ? selectionTargetState.targets
      : initialSelectionTargets;
  const bulkActionStatus =
    bulkActionState.scope === selectionScope ? bulkActionState.status : "";
  const updateSelection = useCallback(
    (ids: Set<string>) => setSelection({ scope: selectionScope, ids }),
    [selectionScope],
  );
  const replaceSelection = useCallback(
    (ids: Set<string>) => {
      setSelection({ scope: selectionScope, ids });
      setSelectionResetKey((current) => current + 1);
    },
    [selectionScope],
  );
  const updateSelectionTargets = useCallback(
    (targets: ThreadSelectionTargets<Thread>) => {
      setSelectionTargetState({ scope: selectionScope, targets });
      setSelection((current) => {
        if (current.scope !== selectionScope) return current;
        const visibleIds = new Set(targets.allIds);
        const ids = new Set(
          [...current.ids].filter((id) => visibleIds.has(id)),
        );
        return ids.size === current.ids.size
          ? current
          : { scope: selectionScope, ids };
      });
    },
    [selectionScope],
  );
  const requestActionForThreads = useCallback(
    (threadIds: string[], action: ThreadBulkAction) => {
      const ids = new Set(threadIds);
      const threads = selectionTargets.items.filter((thread) => ids.has(thread.id));
      if (threads.length === 0) return;
      const id = ++bulkActionSequence.current;
      setBulkActionState({ scope: selectionScope, id, status: "" });
      void runThreadAction({ view: folder, threads, action }).then((result) => {
        if (result.failed > 0 || actionDestination(action)) return;
        setBulkActionState((current) => {
          if (current.scope !== selectionScope || current.id !== id) return current;
          const label = result.total === 1 ? "conversation" : "conversations";
          return { ...current, status: `Updated ${result.total} ${label}` };
        });
      });
    },
    [folder, runThreadAction, selectionScope, selectionTargets.items],
  );
  const requestBulkAction = useCallback(
    (action: ThreadBulkAction) => {
      requestActionForThreads([...selectedThreadIds], action);
    },
    [requestActionForThreads, selectedThreadIds],
  );
  const toggleSelectedUnread = useCallback(() => {
    if (!account.capabilities.includes("markUnread")) return;
    const selectedThreads = selectionTargets.items.filter((thread) =>
      selectedThreadIds.has(thread.id),
    );
    if (selectedThreads.length === 0) return;
    requestBulkAction({
      type: "unread",
      unread: !selectedThreads.some((thread) => thread.unread),
    });
  }, [account.capabilities, requestBulkAction, selectedThreadIds, selectionTargets]);
  const toggleActiveUnread = useCallback(
    (threadId: string) => {
      if (!account.capabilities.includes("markUnread")) return;
      const thread = selectionTargets.items.find((item) => item.id === threadId);
      if (!thread) return;
      requestActionForThreads([threadId], {
        type: "unread",
        unread: !thread.unread,
      });
    },
    [account.capabilities, requestActionForThreads, selectionTargets.items],
  );
  const dropSelection = useCallback(
    (target: ThreadDropTarget) => {
      if (target.type === "archive") {
        requestBulkAction({ type: "archive" });
        return;
      }
      if (target.type === "unread") {
        requestBulkAction({ type: "unread", unread: true });
        return;
      }
      if (target.type === "move") {
        requestBulkAction({
          type: "move",
          destination: target.destination,
        });
        return;
      }
      const destination = collections.find(
        (item) => item.id === target.collectionId,
      );
      if (!destination || folder === collectionViewId(destination.id)) return;
      requestBulkAction({
        type: "collection",
        collectionId: destination.id,
        selected: true,
        removeFromList: destination.kind === "folder",
      });
    },
    [collections, folder, requestBulkAction],
  );

  if (searchState.query !== querySearch) {
    setSearchState((current) => ({
      query: querySearch,
      value:
        current.value.trim() === current.query ? querySearch : current.value,
    }));
  }

  const search = searchState.value;

  useEffect(() => {
    if (preview) return;
    const next = search.trim();
    if (next === (query.q ?? "")) return;
    const handle = window.setTimeout(() => {
      router.replace(
        mailFolderHref(
          folder,
          { ...query, q: next || undefined, offset: 0 },
          account.id,
        ),
        { scroll: false },
      );
    }, 250);
    return () => window.clearTimeout(handle);
  }, [account.id, folder, preview, query, router, search]);

  const filtered = Boolean(
    query.q?.trim() || query.unread || query.hasAttachment,
  );
  const paneMeta = filtered
    ? `${initialPage.total} ${initialPage.total === 1 ? "result" : "results"}`
    : undefined;

  const updateQuery = (patch: Partial<ThreadListQuery>) => {
    router.replace(
      mailFolderHref(folder, { ...query, ...patch, offset: 0 }, account.id),
      { scroll: false },
    );
  };

  return (
    <>
      <PaneHeader
        title={title}
        titleHidden
        tools={
          <ListToolbar
            account={account}
            folder={folder}
            collections={collections}
            collection={collection}
            query={{ ...query, q: search }}
            supportsSort={account.capabilities.includes("sort")}
            selectionTargets={selectionTargets}
            selectedThreadIds={selectedThreadIds}
            bulkActionStatus={bulkActionStatus}
            onBulkAction={requestBulkAction}
            onSelectionChange={replaceSelection}
            onSearch={(value) =>
              setSearchState((current) => ({ ...current, value }))
            }
            onQuery={updateQuery}
          />
        }
        meta={paneMeta}
      />
      <FolderResults
        key={threadQueryToSearch(query).toString()}
        folder={folder}
        initialPage={initialPage}
        query={query}
        preview={preview}
        selectedThreadIds={selectedThreadIds}
        onSelectionChange={updateSelection}
        onToggleSelectedUnread={toggleSelectedUnread}
        onToggleActiveUnread={toggleActiveUnread}
        onSelectionTargetsChange={updateSelectionTargets}
        selectionResetKey={selectionResetKey}
        onSelectionDrop={dropSelection}
      />
    </>
  );
}

function FolderResults({
  folder,
  initialPage: incomingPage,
  query,
  preview,
  selectedThreadIds,
  onSelectionChange,
  onToggleSelectedUnread,
  onToggleActiveUnread,
  onSelectionTargetsChange,
  selectionResetKey,
  onSelectionDrop,
}: {
  folder: MailViewId;
  initialPage: ThreadListPage;
  query: ThreadListQuery;
  preview: boolean;
  selectedThreadIds: ReadonlySet<string>;
  onSelectionChange: (selectedIds: Set<string>) => void;
  onToggleSelectedUnread: () => void;
  onToggleActiveUnread: (threadId: string) => void;
  onSelectionTargetsChange: (targets: ThreadSelectionTargets<Thread>) => void;
  selectionResetKey: number;
  onSelectionDrop: (target: ThreadDropTarget) => void;
}) {
  const {
    account,
    collections,
    deleteDraft,
    openThreadComposer,
    navigatePane,
    folderScroll,
    rememberFolderPage,
    runThreadAction,
    compose,
    pending,
    preferences,
    recallSend,
    sendPendingNow,
    settlePendingSend,
  } = useMailShell();
  const listRef = useRef<HTMLDivElement>(null);
  const scrollKey = folderPageCacheKey(folder, threadQueryToSearch(query).toString());
  useLayoutEffect(() => {
    const saved = folderScroll.get(scrollKey);
    if (listRef.current && saved !== undefined) listRef.current.scrollTop = saved;
  }, [folderScroll, scrollKey]);
  const openThread = useCallback((id: string) => {
    if (listRef.current) folderScroll.set(scrollKey, listRef.current.scrollTop);
    navigatePane(mailThreadHref(folder, id, query, account.id));
  }, [account.id, folder, folderScroll, navigatePane, query, scrollKey]);
  const threadChanges = useThreadChanges();
  const [sourcePage, setSourcePage] = useState(incomingPage);
  const initialPage = isOlderSnapshot(incomingPage.threads, sourcePage.threads)
    ? sourcePage
    : incomingPage;
  /** Rows after page one, which every refresh replaces. */
  const [more, setMore] = useState<{
    signature: string;
    pages: Thread[][];
    hasMore: boolean;
  } | null>(null);
  const refetching = useRef(false);
  const [deletedDrafts, setDeletedDrafts] =
    useState<ReadonlySet<string>>(EMPTY_THREAD_SELECTION);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [keyboardThreadId, setKeyboardActiveThreadId] = useState<
    string | null
  >(null);

  if (sourcePage !== initialPage) {
    setSourcePage(initialPage);
    setMore((current) => {
      if (!current || !initialPage.hasMore) return null;
      const pushedOff = rowsPushedOffPage(sourcePage, initialPage, query);
      return pushedOff.length > 0
        ? { ...current, pages: [pushedOff, ...current.pages] }
        : current;
    });
  }

  const hasMore = more?.hasMore ?? initialPage.hasMore;
  const signature = threadPageSignature(initialPage);
  const threads = useMemo(() => {
    void threadChanges;
    return mergeThreadPages([
      applyRecentThreadChanges(account.id, folder, initialPage.threads, {
        query,
        restore: true,
        hasMore: initialPage.hasMore,
      }),
      ...(more?.pages ?? []).map((page) =>
        applyRecentThreadChanges(account.id, folder, page, { query }),
      ),
    ]).filter((thread) => !thread.draftId || !deletedDrafts.has(thread.draftId));
  }, [
    account.id,
    deletedDrafts,
    folder,
    initialPage,
    more?.pages,
    query,
    threadChanges,
  ]);
  const keyboardActiveThreadId = threads.some(
    (thread) => thread.id === keyboardThreadId,
  )
    ? keyboardThreadId
    : null;
  const renderedThreadIds = useMemo(
    () => new Set(threads.map((thread) => thread.id)),
    [threads],
  );
  const collection = collections.find(
    (item) => item.id === collectionIdFromView(folder),
  );
  const emptyState = collection
    ? collection.kind === "label"
      ? {
          title: "No conversations with this label",
          hint: "Add this label from any conversation to find it here.",
        }
      : {
          title: "This folder is empty",
          hint: "Move a conversation here to keep related mail together.",
        }
    : undefined;

  // Moves the highlight on before the row leaves, so the next key press works.
  const moveActiveThread = useCallback(
    (thread: Thread, action: ThreadBulkAction) => {
      setKeyboardActiveThreadId((current) =>
        current === thread.id
          ? (threadAfterMove(threads, thread.id)?.id ?? null)
          : current,
      );
      void runThreadAction({ view: folder, threads: [thread], action });
    },
    [folder, runThreadAction, threads],
  );

  const removeDraftRow = useCallback(
    async (draftId?: string) => {
      if (draftId && (await deleteDraft(draftId))) {
        setDeletedDrafts((current) => new Set([...current, draftId]));
      }
    },
    [deleteDraft],
  );

  // Conversations opened from here step through the rows that are loaded now.
  useEffect(() => {
    if (preview) return;
    rememberFolderPage(
      folder,
      threadQueryToSearch({ ...query, limit: undefined, offset: 0 }).toString(),
      { ...initialPage, threads, hasMore },
    );
  }, [folder, hasMore, initialPage, preview, query, rememberFolderPage, threads]);

  // Rows after page one can move or change too. Fetch them again whenever page
  // one shows that something did, and keep the current ones until that is done.
  useEffect(() => {
    if (!more || more.signature === signature || refetching.current) return;
    refetching.current = true;
    const count = mergeThreadPages(more.pages).length;
    void (async () => {
      const pages: Thread[][] = [];
      let offset = initialPage.threads.length;
      const end = offset + count;
      let next = true;
      while (next && offset < end) {
        const page = await fetchThreadPage(account.id, folder, {
          ...query,
          limit: Math.min(50, Math.max(PAGE_SIZE, end - offset)),
          offset,
        });
        if (!page) return;
        pages.push(page.threads);
        offset += page.threads.length;
        next = page.hasMore && page.threads.length > 0;
      }
      // Leave rows that changed meanwhile to the next refresh.
      setMore((current) =>
        current === more ? { signature, pages, hasMore: next } : current,
      );
    })().finally(() => {
      refetching.current = false;
    });
  }, [account.id, folder, initialPage, more, query, signature]);

  useEffect(() => {
    for (const item of pending) {
      if (
        !item.input.inReplyTo &&
        item.status === "sent" &&
        item.delivery?.threadId &&
        renderedThreadIds.has(item.delivery.threadId)
      ) {
        settlePendingSend(item.id);
      }
    }
  }, [pending, renderedThreadIds, settlePendingSend]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const keybinds = preferences.keybinds;
      if (isTyping(event)) {
        return;
      }
      if (
        enabledKeybindMatchesEvent(
          event,
          keybinds.toggleRead,
          preferences.singleKeyShortcuts,
        )
      ) {
        if (selectedThreadIds.size > 0) {
          event.preventDefault();
          onToggleSelectedUnread();
          return;
        }
        if (keyboardActiveThreadId) {
          event.preventDefault();
          onToggleActiveUnread(keyboardActiveThreadId);
          return;
        }
      }

      const activeThreadId =
        keyboardActiveThreadId ??
        (selectedThreadIds.size === 1
          ? selectedThreadIds.values().next().value
          : undefined);
      const activeThread = threads.find((item) => item.id === activeThreadId);
      const move = activeThread
        ? moveForEvent(event, threadFolder(folder, activeThread), account, preferences)
        : null;
      if (activeThread && move) {
        event.preventDefault();
        moveActiveThread(activeThread, move);
        return;
      }
      if (
        activeThreadId &&
        (enabledKeybindMatchesEvent(
          event,
          keybinds.reply,
          preferences.singleKeyShortcuts,
        ) ||
          enabledKeybindMatchesEvent(
            event,
            keybinds.forward,
            preferences.singleKeyShortcuts,
          ))
      ) {
        event.preventDefault();
        const mode = enabledKeybindMatchesEvent(
          event,
          keybinds.reply,
          preferences.singleKeyShortcuts,
        )
          ? "reply"
          : "forward";
        openThreadComposer(activeThreadId, mode);
        openThread(activeThreadId);
        return;
      }

      const movingDown =
        enabledKeybindMatchesEvent(
          event,
          keybinds.moveNext,
          preferences.singleKeyShortcuts,
        );
      const movingUp =
        enabledKeybindMatchesEvent(
          event,
          keybinds.movePrev,
          preferences.singleKeyShortcuts,
        );
      if (movingDown || movingUp) {
        if (threads.length === 0) return;
        event.preventDefault();
        setKeyboardActiveThreadId(() => {
          const currentIndex = threads.findIndex(
            (thread) => thread.id === keyboardActiveThreadId,
          );
          const nextIndex =
            currentIndex < 0
              ? movingDown
                ? 0
                : threads.length - 1
              : Math.max(
                  0,
                  Math.min(
                    threads.length - 1,
                    currentIndex + (movingDown ? 1 : -1),
                  ),
                );
          return threads[nextIndex]?.id ?? null;
        });
        return;
      }

      if (
        keyboardActiveThreadId &&
        (enabledKeybindMatchesEvent(
          event,
          keybinds.openThread,
          preferences.singleKeyShortcuts,
        ) ||
          enabledKeybindMatchesEvent(
            event,
            keybinds.toggleSelect,
            preferences.singleKeyShortcuts,
          )) &&
        !(event.target instanceof Element &&
          event.target.closest("a, button, input, select, textarea"))
      ) {
        event.preventDefault();
        if (
          enabledKeybindMatchesEvent(
            event,
            keybinds.toggleSelect,
            preferences.singleKeyShortcuts,
          )
        ) {
          const next = new Set(selectedThreadIds);
          if (next.has(keyboardActiveThreadId)) {
            next.delete(keyboardActiveThreadId);
          } else {
            next.add(keyboardActiveThreadId);
          }
          onSelectionChange(next);
        } else {
          openThread(keyboardActiveThreadId);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    account,
    folder,
    keyboardActiveThreadId,
    moveActiveThread,
    onToggleActiveUnread,
    onToggleSelectedUnread,
    onSelectionChange,
    openThreadComposer,
    preferences,
    query,
    openThread,
    selectedThreadIds,
    threads,
  ]);

  return (
    <div
      ref={listRef}
      onScroll={(event) => {
        const list = event.currentTarget;
        if (list.getClientRects().length) folderScroll.set(scrollKey, list.scrollTop);
      }}
      {...stylex.props(styles.readerList)}
    >
      {loadError ? (
        <div role="alert" {...stylex.props(styles.empty)}>
          <div {...stylex.props(styles.emptyTitle)}>
            Couldn’t load more messages
          </div>
          <div {...stylex.props(styles.emptyHint)}>
            Check your connection, then try again.
          </div>
          <Button type="button" onClick={() => void loadMore()}>
            Try again
          </Button>
        </div>
      ) : (
        <>
          {pending
            .filter(
              (item) =>
                !item.input.inReplyTo &&
                !(
                  item.status === "sent" &&
                  item.delivery?.threadId &&
                  renderedThreadIds.has(item.delivery.threadId)
                ),
            )
            .map((item) => (
              <PendingSendRow
                key={item.id}
                pending={item}
                onUndo={() => recallSend(item.id)}
                onSendNow={() => sendPendingNow(item.id)}
              />
            ))}
          <ThreadList
            account={account}
            threads={threads}
            query={query}
            hasMore={hasMore}
            loadingMore={loadingMore}
            hrefForThread={(id) =>
              mailThreadHref(folder, id, query, account.id)
            }
            onOpen={openThread}
            onCompose={compose}
            onAction={(items, action) =>
              runThreadAction({ view: folder, threads: items, action })
            }
            onDelete={(_id, draftId) => void removeDraftRow(draftId)}
            onMore={() => void loadMore()}
            density={preferences.density}
            messagePreview={preferences.messagePreview}
            keybinds={preferences.keybinds}
            singleKeyShortcuts={preferences.singleKeyShortcuts}
            emptyState={emptyState}
            selectedThreadIds={selectedThreadIds}
            keyboardActiveThreadId={keyboardActiveThreadId}
            onSelectionChange={onSelectionChange}
            onSelectionTargetsChange={onSelectionTargetsChange}
            selectionResetKey={selectionResetKey}
            onSelectionDrop={onSelectionDrop}
          />
        </>
      )}
    </div>
  );

  async function loadMore() {
    if (loadingMore) return;
    setLoadingMore(true);
    setLoadError(false);
    // Rows that were moved away no longer count on the server either, so an
    // offset that ignored them would skip conversations.
    const page = await fetchThreadPage(account.id, folder, {
      ...query,
      limit: PAGE_SIZE,
      offset: threads.length,
    });
    if (page) {
      setMore((current) => ({
        signature: current?.signature ?? signature,
        pages: [...(current?.pages ?? []), page.threads],
        hasMore: page.hasMore,
      }));
    } else {
      setLoadError(true);
    }
    setLoadingMore(false);
  }
}

async function fetchThreadPage(
  accountId: string,
  folder: MailViewId,
  query: ThreadListQuery,
) {
  const params = threadQueryToSearch(query);
  params.set("folder", folder);
  params.set("account", accountId);
  const started = beginMailboxRequest();
  const response = await fetch(`/api/mail/threads?${params}`, { cache: "no-store" }).catch(() => null);
  if (!response?.ok) return null;
  const page = (await response.json().catch(() => null)) as ThreadListPage | null;
  if (page) keepListAge(page.threads, started);
  return page;
}

/** The move a shortcut asks for, given the folder the conversation is in. */
function moveForEvent(
  event: KeyboardEvent,
  folder: string,
  account: MailAccount,
  { keybinds, singleKeyShortcuts }: UserPreferences,
): ThreadBulkAction | null {
  if (!account.capabilities.includes("archive") || !canMoveThread(folder)) return null;
  const pressed = (id: "archive" | "moveToInbox") =>
    enabledKeybindMatchesEvent(event, keybinds[id], singleKeyShortcuts);
  if (pressed("archive") && folder !== "archived") return { type: "archive" };
  if ((pressed("archive") || pressed("moveToInbox")) && canMoveToInbox(folder)) {
    return { type: "move", destination: "inbox" };
  }
  return null;
}

export function ThreadRoute({
  folder,
  detail,
  query,
}: {
  folder: MailViewId;
  detail: ThreadDetail;
  query: ThreadListQuery;
}) {
  const {
    account,
    navigatePane,
    collections,
    runThreadAction,
    userEmail,
    sessionUser,
    ownEmails,
    userName,
    pending,
    recalled,
    clearRecalled,
    sending,
    registerView,
    recallSend,
    sendPendingNow,
    settlePendingSend,
    sendCompose,
    rememberFolderPage,
    getFolderPage,
    preferences,
    threadComposeIntent,
    clearThreadComposeIntent,
  } = useMailShell();
  const [replyMode, setReplyMode] = useState<ReplyMode | null>(null);
  const [animateReplyComposer, setAnimateReplyComposer] = useState(true);
  useThreadChanges();
  // The server copy can be older than a change made here or in a list.
  const current = applyRecentChangesToThread(account.id, detail);
  const threadUnread = current.unread;
  const currentFolder = threadFolder(folder, current);
  const openedThread = useRef<string | null>(null);
  const href = mailThreadHref(folder, detail.id, query, account.id);
  const queryString = threadQueryToSearch({
    ...query,
    limit: undefined,
    offset: 0,
  }).toString();
  const navigationKey = folderPageCacheKey(folder, queryString);
  const [navigationState, setNavigationState] = useState<{
    key: string;
    page: ThreadListPage | null;
  }>(() => ({
    key: navigationKey,
    page: getFolderPage(folder, queryString),
  }));
  const navigationPage =
    navigationState.key === navigationKey
      ? navigationState.page
      : getFolderPage(folder, queryString);

  // Read conversations stay in the order, or an unread list would lose its place.
  const recentNavigation = (keepRead: boolean) =>
    navigationPage
      ? applyRecentThreadChanges(account.id, folder, navigationPage.threads, {
          query,
          keepRead,
        })
      : [];
  const listedIds = new Set(
    recentNavigation(true).map((thread) => thread.id),
  );
  const { previous: previousThread, next: nextThread } = threadNeighbours(
    navigationPage?.threads ?? EMPTY_THREADS,
    detail.id,
    (thread) => listedIds.has(thread.id),
  );
  const navigationOffset = !navigationPage
    ? 0
    : navigationPage.hasMore &&
        !nextThread &&
        navigationPage.threads.some((thread) => thread.id === detail.id)
      ? recentNavigation(false).length
      : null;

  // Loads the list, or the rows after the last one that is known.
  useEffect(() => {
    if (navigationOffset === null) return;
    let active = true;
    void fetchThreadPage(
      account.id,
      folder,
      threadQueryFromSearch(
        new URLSearchParams([
          ...new URLSearchParams(queryString),
          ["offset", String(navigationOffset)],
        ]),
      ),
    ).then((page) => {
      if (!active || !page) return;
      const known = getFolderPage(folder, queryString);
      const next = {
        ...page,
        threads: known
          ? keepListAge(
              mergeThreadPages([known.threads, page.threads]),
              known.threads,
            )
          : page.threads,
      };
      rememberFolderPage(folder, queryString, next);
      setNavigationState({ key: navigationKey, page: next });
    });
    return () => {
      active = false;
    };
  }, [
    account.id,
    folder,
    getFolderPage,
    navigationKey,
    navigationOffset,
    queryString,
    rememberFolderPage,
  ]);

  const threadSummary = useMemo<Thread>(() => {
    const { messages, ...summary } = detail;
    return {
      ...summary,
      messageCount: messages.length,
      folder: currentFolder,
      unread: threadUnread,
    };
  }, [currentFolder, detail, threadUnread]);

  // Opening a conversation reads it once. Replies that arrive while it is open
  // stay unread, and a failed save is not repeated in a loop.
  useEffect(() => {
    if (openedThread.current === detail.id) return;
    // A cached copy can miss the reply that made this conversation unread.
    if (hasNewerActivity(account.id, detail)) return;
    openedThread.current = detail.id;
    void runThreadAction({
      view: folder,
      threads: [threadSummary],
      action: { type: "unread", unread: false },
      silent: true,
    });
  }, [account.id, detail, folder, runThreadAction, threadSummary]);

  // Hidden routes stay mounted. Showing one again counts as opening it.
  useEffect(
    () => () => {
      openedThread.current = null;
    },
    [],
  );

  useEffect(() => {
    registerView({
      id: threadTabId(account.id, detail.id),
      kind: "thread",
      title: detail.subject || "No subject",
      threadId: detail.id,
      href,
      unread: false,
    });
  }, [account.id, detail.id, detail.subject, href, registerView]);

  const recalledReply = Boolean(
    recalled?.input.inReplyTo &&
      detail.messages.some((message) => message.id === recalled.input.inReplyTo),
  );
  const effectiveReplyMode = replyMode ?? (recalledReply ? "reply" : null);

  const updateReplyMode = useCallback(
    (next: ReplyMode | null) => {
      setAnimateReplyComposer(effectiveReplyMode === null && next !== null);
      if (!next) clearRecalled();
      setReplyMode(next);
    },
    [clearRecalled, effectiveReplyMode],
  );

  useEffect(() => {
    if (threadComposeIntent?.threadId !== detail.id) return;
    const frame = window.requestAnimationFrame(() => {
      updateReplyMode(threadComposeIntent.mode);
      clearThreadComposeIntent();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    clearThreadComposeIntent,
    detail.id,
    threadComposeIntent,
    updateReplyMode,
  ]);

  const setThreadUnread = useCallback(
    async (unread: boolean) => {
      await runThreadAction({
        view: folder,
        threads: [threadSummary],
        action: { type: "unread", unread },
      });
    },
    [folder, runThreadAction, threadSummary],
  );

  const returnToFolder = useCallback(() => {
    navigatePane(mailFolderHref(folder, query, account.id), "replace");
  }, [account.id, folder, navigatePane, query]);

  const afterMove = nextThread ?? previousThread;
  const afterMoveHref = afterMove
    ? mailThreadHref(folder, afterMove.id, query, account.id)
    : mailFolderHref(folder, query, account.id);
  const moveThread = useCallback(
    async (action: ThreadBulkAction) => {
      // Leaving would throw away what is being written.
      const writing = effectiveReplyMode !== null;
      const moved = runThreadAction({
        view: folder,
        threads: [threadSummary],
        action,
        note: writing ? "Your unsent message is still open." : undefined,
        onUndo: writing ? undefined : () => navigatePane(href),
      });
      if (!writing) navigatePane(afterMoveHref, "replace");
      await moved;
    },
    [
      afterMoveHref,
      effectiveReplyMode,
      folder,
      href,
      navigatePane,
      runThreadAction,
      threadSummary,
    ],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const keybinds = preferences.keybinds;
      if (
        isTyping(event)
      ) {
        return;
      }
      if (
        enabledKeybindMatchesEvent(
          event,
          keybinds.reply,
          preferences.singleKeyShortcuts,
        )
      ) {
        event.preventDefault();
        updateReplyMode("reply");
        return;
      }
      if (
        enabledKeybindMatchesEvent(
          event,
          keybinds.forward,
          preferences.singleKeyShortcuts,
        )
      ) {
        event.preventDefault();
        updateReplyMode("forward");
        return;
      }
      const move = moveForEvent(event, currentFolder, account, preferences);
      if (move) {
        event.preventDefault();
        // Holding the key down must not archive one conversation after another.
        if (!event.repeat) void moveThread(move);
        return;
      }
      if (
        enabledKeybindMatchesEvent(
          event,
          keybinds.toggleRead,
          preferences.singleKeyShortcuts,
        ) &&
        account.capabilities.includes("markUnread")
      ) {
        event.preventDefault();
        void setThreadUnread(!threadUnread);
        return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    account,
    currentFolder,
    moveThread,
    preferences,
    setThreadUnread,
    threadUnread,
    updateReplyMode,
  ]);

  return (
    <>
      <PaneHeader
        title={detail.subject || "No subject"}
        tools={
          <ThreadToolbar
            messageCount={detail.messages.length}
            mode={effectiveReplyMode}
            starred={Boolean(current.favorite)}
            folder={currentFolder}
            collections={collections}
            selectedCollectionIds={[
              ...(detail.collectionIds ?? []),
              collectionIdFromView(currentFolder) ?? "",
            ]}
            canMarkUnread={account.capabilities.includes("markUnread")}
            canStar={account.capabilities.includes("star")}
            canArchive={account.capabilities.includes("archive")}
            canSpam={account.capabilities.includes("spam")}
            canTrash={account.capabilities.includes("trash")}
            hasPrevious={Boolean(previousThread)}
            hasNext={Boolean(nextThread)}
            onMode={updateReplyMode}
            onMarkUnread={async () => {
              const saved = setThreadUnread(true);
              if (effectiveReplyMode === null) returnToFolder();
              await saved;
            }}
            onStar={async (starred) => {
              const saved = runThreadAction({
                view: folder,
                threads: [threadSummary],
                action: { type: "starred", starred },
              });
              if (!starred && folder === "starred") returnToFolder();
              await saved;
            }}
            onArchive={() => moveThread({ type: "archive" })}
            onMove={(destination) => moveThread({ type: "move", destination })}
            onCollection={async (collection, selected) => {
              const action: ThreadBulkAction = {
                type: "collection",
                collectionId: collection.id,
                selected,
                removeFromList: collection.kind === "folder",
              };
              if (collection.kind === "folder") {
                await moveThread(action);
                return;
              }
              const saved = runThreadAction({
                view: folder,
                threads: [threadSummary],
                action,
              });
              if (!selected && collectionViewId(collection.id) === folder) {
                returnToFolder();
              }
              await saved;
            }}
            onPrevious={() => {
              if (previousThread) {
                navigatePane(
                  mailThreadHref(
                    folder,
                    previousThread.id,
                    query,
                    account.id,
                  ),
                );
              }
            }}
            onNext={() => {
              if (nextThread) {
                navigatePane(
                  mailThreadHref(folder, nextThread.id, query, account.id),
                );
              }
            }}
          />
        }
      />
      <div {...stylex.props(styles.reader)}>
        <ThreadView
          accountId={account.id}
          detail={detail}
          userEmail={userEmail}
          ownEmails={ownEmails}
          senderEmail={defaultSenderEmail(
            account.email,
            preferences.defaultSenderAlias,
            sessionUser.email,
          )}
          userName={userName}
          sending={sending}
          pending={pending}
          onUndo={recallSend}
          onSendNow={sendPendingNow}
          onSettled={settlePendingSend}
          recalled={recalled?.input ?? null}
          mode={effectiveReplyMode}
          animateComposerEntrance={animateReplyComposer}
          onMode={updateReplyMode}
          onSend={async (input, files) => {
            const error = await sendCompose(input, files);
            if (!error) {
              setAnimateReplyComposer(true);
              setReplyMode(null);
            }
            return error;
          }}
          loadRemoteImages={preferences.loadRemoteImages}
          includeRedaktFooter={preferences.includeRedaktFooter}
          theme={preferences.theme}
        />
      </div>
    </>
  );
}

function attachmentData(content: NonNullable<ThreadDetail["messages"][number]["attachments"][number]["content"]>) {
  if (typeof content === "string") return content;
  const bytes = content instanceof ArrayBuffer ? new Uint8Array(content) : content;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

export function DraftRoute({ detail }: { detail: ThreadDetail }) {
  const router = useRouter();
  const { account, openDraft } = useMailShell();

  useEffect(() => {
    const message = detail.messages.at(-1);
    if (!message || !detail.draftId) return;
    openDraft({
      ...message.draftContext,
      from: message.from.email || undefined,
      to: message.to.map((address) => address.email).join(", "),
      cc: message.cc?.map((address) => address.email).join(", ") ?? "",
      bcc: message.bcc?.map((address) => address.email).join(", ") ?? "",
      subject: message.subject,
      text: message.text ?? "",
      html: message.html,
      draftId: detail.draftId,
      attachments: message.attachments.flatMap((attachment) =>
        attachment.content
          ? [
              {
                filename: attachment.filename,
                mimeType: attachment.mimeType,
                size: attachment.size,
                data: attachmentData(attachment.content),
              },
            ]
          : [],
      ),
    });
    router.replace(mailFolderHref("drafts", undefined, account.id));
  }, [account.id, detail, openDraft, router]);

  return <MailFolderLoading />;
}

export function MailRouteError({ reset }: { reset: () => void }) {
  return (
    <>
      <PaneHeader title="Unable to load mail" />
      <div role="alert" {...stylex.props(styles.empty)}>
        <div {...stylex.props(styles.emptyTitle)}>Couldn’t load this page</div>
        <div {...stylex.props(styles.emptyHint)}>
          Check your connection, then try again.
        </div>
        <Button type="button" onClick={reset}>
          Try again
        </Button>
      </div>
    </>
  );
}

export function MailRouteNotFound() {
  const { account } = useMailShell();
  return (
    <>
      <PaneHeader title="Page not found" />
      <div {...stylex.props(styles.empty)}>
        <div {...stylex.props(styles.emptyTitle)}>This mail page doesn’t exist</div>
        <div {...stylex.props(styles.emptyHint)}>
          The folder or conversation may have moved.
        </div>
        <Link
          href={mailFolderHref("inbox", undefined, account.id)}
          {...stylex.props(styles.action)}
        >
          Open inbox
        </Link>
      </div>
    </>
  );
}

function isTyping(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null;
  return Boolean(
    target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable),
  );
}
