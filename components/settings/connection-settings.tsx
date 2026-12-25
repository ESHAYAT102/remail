"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import * as stylex from "@stylexjs/stylex";
import { useMailShell } from "@/components/shell/app-shell";
import { Button } from "@/components/ui/button";
import type { DomainSetup } from "@/lib/mail/types";
import { colors, fonts, space } from "@/theme/tokens.stylex";
import { recheckDomain } from "./connection-client";
import { ConnectionDialog } from "./connection-dialog";
import { createMailCheck, initialProgress } from "./missing-mail";
import { SettingsCard, SettingsPage, SettingsRow } from "./settings-ui";

// Same public endpoint as the Resend onboarding flow.
const webhookUrl = "https://mail.eshayat.com/api/webhooks/resend";
const domainStatus = { ok: "Verified", partial: "Partially verified", pending: "Pending" };

const styles = stylex.create({
  content: {
    width: "100%",
    minWidth: 0,
    color: colors.text,
    fontSize: fonts.uiSize,
    lineHeight: fonts.uiLine,
    overflowWrap: "anywhere",
  },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[3],
  },
  copy: { flex: "1 1 240px", minWidth: 0 },
  title: { fontSize: fonts.uiSize, fontWeight: 550, margin: 0 },
  note: { margin: 0, fontSize: fonts.captionSize, lineHeight: fonts.captionLine },
  status: { fontVariantNumeric: "tabular-nums" },
  error: { color: colors.danger },
  summary: {
    cursor: "pointer",
    width: "fit-content",
    minHeight: 24,
    paddingBlock: space[1],
    marginBlockStart: space[2],
    fontWeight: 500,
  },
  records: {
    listStyle: "none",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space[4],
    marginBlock: space[2],
    padding: 0,
  },
  value: { userSelect: "all", whiteSpace: "pre-wrap" },
});

function DomainRecords({ domain }: { domain: DomainSetup }) {
  if (!domain.records.length) {
    return <p {...stylex.props(styles.note)}>No DNS records available.</p>;
  }
  return (
    <details>
      <summary {...stylex.props(styles.summary)}>DNS records ({domain.records.length})</summary>
      <ul {...stylex.props(styles.records)}>
        {domain.records.map((record, index) => {
          const check = domain.checks.find((item) =>
            item.type === record.type && item.host === record.host &&
            item.value === record.value && item.priority === record.priority,
          );
          return (
            <li key={index}>
              <strong>{record.type}</strong>
              {` · ${check ? check.ok ? "Verified" : "Pending" : "Not checked"}`}
              {record.priority != null ? ` · Priority ${record.priority}` : null}
              <div>Host: <code {...stylex.props(styles.value)}>{record.host || "@"}</code></div>
              <div>Value: <code {...stylex.props(styles.value)}>{record.value}</code></div>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

function DomainRow({
  domain,
  demoMode,
  onVerified,
}: {
  domain: DomainSetup;
  demoMode: boolean;
  onVerified: (domain: DomainSetup) => void;
}) {
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  return (
    <SettingsRow>
      <div {...stylex.props(styles.content)}>
        <div {...stylex.props(styles.row)}>
          <div {...stylex.props(styles.copy)}>
            <h3 {...stylex.props(styles.title)}>{domain.name} · {domainStatus[domain.status]}</h3>
            {domain.mailbox ? <div>{domain.mailbox}</div> : null}
            {domain.lastCheckedAt ? (
              <p {...stylex.props(styles.note)}>
                Last checked: <time dateTime={domain.lastCheckedAt}>
                  {domain.lastCheckedAt.slice(0, 16).replace("T", " ")} UTC
                </time>
              </p>
            ) : null}
          </div>
          {!demoMode ? (
            <Button
              variant="soft"
              disabled={checking}
              aria-label={`Recheck DNS for ${domain.name}`}
              onClick={async () => {
                setChecking(true);
                setError("");
                setResult("");
                const response = await recheckDomain(domain.id);
                setChecking(false);
                if ("domain" in response) {
                  setResult(`DNS checked. ${domainStatus[response.domain.status]}.`);
                  onVerified(response.domain);
                } else if ("error" in response) {
                  setError(response.error);
                }
              }}
            >
              {checking ? "Checking…" : "Recheck DNS"}
            </Button>
          ) : null}
        </div>
        <div role="status">{checking ? "Checking DNS…" : result}</div>
        {error ? <div role="alert" {...stylex.props(styles.error)}>{error}</div> : null}
        <DomainRecords domain={domain} />
      </div>
    </SettingsRow>
  );
}

function WebhookRow() {
  const [copied, setCopied] = useState<boolean>();
  return (
    <SettingsRow>
      <div {...stylex.props(styles.content, styles.row)}>
        <div {...stylex.props(styles.copy)}>
          <h3 {...stylex.props(styles.title)}>Webhook URL</h3>
          <div {...stylex.props(styles.value)}>{webhookUrl}</div>
          <p {...stylex.props(styles.note)}>Use this endpoint for the email.received event in Resend.</p>
          <div role="status" {...stylex.props(copied === false && styles.error)}>
            {copied === false ? "Select the URL and copy it manually." : copied ? "URL copied." : ""}
          </div>
        </div>
        <Button
          variant="soft"
          onClick={async () => {
            setCopied(undefined);
            try {
              await navigator.clipboard.writeText(webhookUrl);
              setCopied(true);
            } catch {
              setCopied(false);
            }
          }}
        >
          Copy URL
        </Button>
      </div>
    </SettingsRow>
  );
}

export function ConnectionSettings({ domains }: { domains: DomainSetup[] }) {
  const router = useRouter();
  const { demoMode, setDomain } = useMailShell();
  const [refreshing, startRefresh] = useTransition();
  const [added, setAdded] = useState("");
  const [saved, setSaved] = useState(false);
  const [progress, setProgress] = useState(initialProgress);
  const [check] = useState(() => createMailCheck(setProgress));
  useEffect(() => check.cancel, [check]);
  const running = progress.phase === "checking" || progress.phase === "stopping";

  function refreshDomain(domain: DomainSetup) {
    const next = domains.some((item) => item.id === domain.id)
      ? domains.map((item) => item.id === domain.id ? domain : item)
      : [...domains, domain];
    setDomain(next.find((item) => item.status !== "ok") ?? next[0]);
    startRefresh(() => router.refresh());
  }

  return (
    <SettingsPage
      title="Connection"
      description={demoMode
        ? "Demo mode is read-only. Connect a live account to manage domains and check for missing mail."
        : "Manage your domains, check for missing mail and update your Resend connection."}
    >
      <SettingsCard title="Domains">
        {domains.map((domain) => (
          <DomainRow key={domain.id} domain={domain} demoMode={demoMode} onVerified={refreshDomain} />
        ))}
        {!demoMode || !domains.length ? (
          <SettingsRow>
            <div {...stylex.props(styles.content, styles.row)}>
              <div {...stylex.props(styles.copy)}>
                {!domains.length ? <div>No domains connected.</div> : null}
                <div role="status">
                  {added || (!demoMode && "Add a domain you manage to send and receive mail.")}
                </div>
              </div>
              {!demoMode ? (
                <ConnectionDialog
                  domains={domains}
                  disabled={running || refreshing}
                  onSaved={(domain) => {
                    if (!domain) return;
                    check.reset();
                    setAdded(`${domain.name} added. Review its DNS records.`);
                    refreshDomain(domain);
                  }}
                />
              ) : null}
            </div>
          </SettingsRow>
        ) : null}
      </SettingsCard>
      {!demoMode ? (
        <>
          <SettingsCard title="Missing mail">
            <SettingsRow>
              <div {...stylex.props(styles.content, styles.row)}>
                <div {...stylex.props(styles.copy)}>
                  <div>{domains.length
                    ? "Import messages received by Resend that are missing from Remail."
                    : "Add a domain before checking for missing mail."}</div>
                  <div role="status" {...stylex.props(styles.status)}>
                    {progress.phase === "checking" && "Checking… "}
                    {progress.phase === "stopping" && "Stopping after this batch… "}
                    {progress.phase === "stopped" && "Stopped. "}
                    {progress.phase === "complete" && "Check complete. "}
                    {progress.phase !== "idle" && `${progress.checked} checked, ${progress.imported} imported.`}
                  </div>
                  {progress.error ? <div role="alert" {...stylex.props(styles.error)}>{progress.error}</div> : null}
                </div>
                <Button
                  disabled={progress.phase === "stopping" || (!running && !domains.length)}
                  onClick={async () => {
                    if (running) check.stop();
                    else if (await check.run()) router.refresh();
                  }}
                >
                  {running ? "Stop" : progress.phase === "stopped" ? "Resume" : "Check for missing mail"}
                </Button>
              </div>
            </SettingsRow>
          </SettingsCard>
          <SettingsCard title="Resend">
            <WebhookRow />
            <SettingsRow>
              <div {...stylex.props(styles.content, styles.row)}>
                <div {...stylex.props(styles.copy)}>
                  <h3 {...stylex.props(styles.title)}>API key and webhook signing secret</h3>
                  <div role="status">{saved ? "Resend credentials saved." : "Saved credentials stay hidden."}</div>
                </div>
                <ConnectionDialog
                  disabled={running}
                  onSaved={() => {
                    check.reset();
                    setSaved(true);
                    router.refresh();
                  }}
                />
              </div>
            </SettingsRow>
          </SettingsCard>
        </>
      ) : null}
    </SettingsPage>
  );
}
