"use client";

import { useSyncExternalStore } from "react";

export type NotificationPermissionState =
  | NotificationPermission
  | "unsupported"
  | "unknown";

const SETTING_KEY = "remail:new-mail-notifications:v1";
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribeSetting(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    // A null key means that all storage was cleared.
    if (event.key === SETTING_KEY || event.key === null) listener();
  };
  listeners.add(listener);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function subscribePermission(listener: () => void) {
  let status: PermissionStatus | null = null;
  let active = true;
  listeners.add(listener);
  // Not every browser reports permission changes, so check on return as well.
  window.addEventListener("focus", listener);
  navigator.permissions
    ?.query({ name: "notifications" })
    .then((result) => {
      if (!active) return;
      status = result;
      status.addEventListener("change", listener);
    })
    .catch(() => undefined);
  return () => {
    active = false;
    listeners.delete(listener);
    window.removeEventListener("focus", listener);
    status?.removeEventListener("change", listener);
  };
}

function settingSnapshot() {
  try {
    return window.localStorage.getItem(SETTING_KEY) ?? "";
  } catch {
    return "";
  }
}

function permissionSnapshot(): NotificationPermissionState {
  // Web Locks let one open tab check for mail on behalf of the others.
  if (
    !window.isSecureContext ||
    !("Notification" in window) ||
    !("locks" in navigator)
  ) {
    return "unsupported";
  }
  return Notification.permission;
}

function saveSetting(session: string | null) {
  try {
    if (session) window.localStorage.setItem(SETTING_KEY, session);
    else window.localStorage.removeItem(SETTING_KEY);
  } catch {
    return false;
  }
  emit();
  return true;
}

/**
 * `session` changes each time notifications are turned on and is empty while
 * they are off or the browser does not allow them.
 */
export function useNotificationSetting() {
  const saved = useSyncExternalStore(subscribeSetting, settingSnapshot, () => "");
  const permission = useSyncExternalStore<NotificationPermissionState>(
    subscribePermission,
    permissionSnapshot,
    () => "unknown",
  );
  return { permission, session: permission === "granted" ? saved : "" };
}

export type EnableNotificationsResult =
  | "enabled"
  | "denied"
  | "dismissed"
  | "unsupported"
  | "storage";

/** Call this only from a click, because it can open the permission prompt. */
export async function enableNotifications(): Promise<EnableNotificationsResult> {
  if (permissionSnapshot() === "unsupported") return "unsupported";
  const permission = await Notification.requestPermission().catch(
    () => Notification.permission,
  );
  emit();
  if (permission === "denied") return "denied";
  if (permission !== "granted") return "dismissed";
  try {
    // Chrome on Android grants permission but throws here.
    const confirmation = new Notification("Notifications are on", {
      body: "New Inbox mail will appear here.",
      icon: "/logo.png",
      tag: "remail:notifications-on",
    });
    confirmation.onclick = () => {
      window.focus();
      confirmation.close();
    };
  } catch {
    return "unsupported";
  }
  return saveSetting(crypto.randomUUID()) ? "enabled" : "storage";
}

export function disableNotifications() {
  return saveSetting(null);
}
