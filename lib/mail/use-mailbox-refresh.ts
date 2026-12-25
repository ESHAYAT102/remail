import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useTransition } from "react";
import { beginMailboxRefresh, endMailboxRefresh } from "./thread-state";

const REFRESH_INTERVAL_MS = 3000;
/** A refresh that takes longer than this no longer holds back the next one. */
const REFRESH_TIMEOUT_MS = 15_000;

/**
 * Refreshes the mailbox while it is visible. Refreshes never overlap, because a
 * new one cancels the last: on a slow connection none would ever finish.
 * Returns a function that refreshes now, or right after the current refresh.
 */
export function useMailboxRefresh() {
  const router = useRouter();
  const pathname = usePathname();
  const [refreshing, startRefresh] = useTransition();
  const active = useRef<ReturnType<typeof beginMailboxRefresh> | null>(null);
  const queued = useRef(false);
  const mounted = useRef(false);

  const start = useCallback(() => {
    if (!mounted.current || document.visibilityState !== "visible") return;
    queued.current = false;
    active.current = beginMailboxRefresh();
    startRefresh(() => router.refresh());
  }, [router]);

  const inProgress = useCallback(
    () =>
      active.current !== null &&
      Date.now() - active.current.at < REFRESH_TIMEOUT_MS,
    [],
  );

  const requestRefresh = useCallback(() => {
    if (inProgress()) queued.current = true;
    else start();
  }, [inProgress, start]);

  // Runs before the effect below, so it never ends a refresh that just began.
  useEffect(() => {
    if (refreshing || !active.current) return;
    endMailboxRefresh(active.current);
    active.current = null;
    if (queued.current) start();
  }, [refreshing, start]);

  useEffect(() => {
    mounted.current = true;
    const poll = () => {
      if (!inProgress()) start();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") requestRefresh();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) onVisible();
    };
    const interval = window.setInterval(poll, REFRESH_INTERVAL_MS);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      mounted.current = false;
      if (active.current) endMailboxRefresh(active.current);
      active.current = null;
      queued.current = false;
      window.clearInterval(interval);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [inProgress, requestRefresh, start]);

  // Both browser history and workspace tabs can restore a cached route.
  useEffect(() => {
    requestRefresh();
  }, [pathname, requestRefresh]);

  return requestRefresh;
}
