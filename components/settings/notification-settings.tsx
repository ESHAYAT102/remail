"use client";

import { useState } from "react";
import {
  disableNotifications,
  enableNotifications,
  useNotificationSetting,
  type EnableNotificationsResult,
} from "@/lib/mail/notification-setting";
import {
  SettingsActions,
  SettingsCard,
  SettingsStatus,
  ToggleSetting,
} from "./settings-ui";

const UNSUPPORTED =
  "This browser can’t show desktop notifications from Remail. Open Remail in a current desktop browser to use them.";
const BLOCKED =
  "Notifications are blocked for Remail. Allow them in this browser’s site settings, then turn this on.";
const DESCRIPTION =
  "Show new Inbox mail while you use another tab or app. Remail checks about once a minute and must stay open in a tab. This setting applies only to this browser.";

const problems: Record<Exclude<EnableNotificationsResult, "enabled">, string> = {
  unsupported: UNSUPPORTED,
  denied: "Unable to turn on notifications while this browser blocks them.",
  dismissed:
    "Notifications need your permission. Turn this on again and choose Allow.",
  storage:
    "Unable to save this setting. Allow Remail to store data in this browser and try again.",
};

export function NotificationSettings() {
  const { permission, session } = useNotificationSetting();
  const [problem, setProblem] = useState("");

  async function change(enabled: boolean) {
    setProblem("");
    if (!enabled) {
      if (!disableNotifications()) setProblem(problems.storage);
      return;
    }
    const result = await enableNotifications();
    if (result !== "enabled") setProblem(problems[result]);
  }

  return (
    <SettingsCard title="Notifications">
      <ToggleSetting
        id="new-mail-notifications"
        label="Show desktop notifications"
        description={
          permission === "unsupported"
            ? UNSUPPORTED
            : permission === "denied"
              ? BLOCKED
              : DESCRIPTION
        }
        checked={session !== ""}
        disabled={permission === "unsupported"}
        onChange={(enabled) => void change(enabled)}
      />
      {problem && !(problem === problems.denied && permission !== "denied") ? (
        <SettingsActions>
          <SettingsStatus message={problem} error />
        </SettingsActions>
      ) : null}
    </SettingsCard>
  );
}
