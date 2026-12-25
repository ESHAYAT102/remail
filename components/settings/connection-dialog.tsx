"use client";

import { useId, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import type { DomainSetup } from "@/lib/mail/types";
import { colors, fonts, space } from "@/theme/tokens.stylex";
import { addDomain, saveCredentials } from "./connection-client";
import { SettingsStatus, settingsControlClass } from "./settings-ui";

const styles = stylex.create({
  popup: { maxHeight: "90dvh", overflowY: "auto" },
  fields: { display: "grid", gap: space[4] },
  label: {
    display: "grid",
    gap: space[2],
    color: colors.text,
    fontSize: fonts.uiSize,
    lineHeight: fonts.uiLine,
    fontWeight: 500,
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: space[2],
    marginBlockStart: space[3],
  },
});

const domainFields = [
  { name: "name", label: "Domain", placeholder: "example.com" },
  { name: "mailbox", label: "Mailbox name (before @)", placeholder: "hello" },
];
const credentialFields = [
  { name: "apiKey", label: "Resend API key", placeholder: "re_…" },
  { name: "webhookSecret", label: "Webhook signing secret", placeholder: "whsec_…" },
];

export function ConnectionDialog({
  domains,
  disabled,
  onSaved,
}: {
  domains?: DomainSetup[];
  disabled: boolean;
  onSaved: (domain?: DomainSetup) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ error: string; field?: string }>();
  const statusId = useId();
  const title = domains ? "Add domain" : "Update credentials";

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        setProblem(undefined);
        setOpen(next);
      }}
    >
      <Dialog.Trigger
        disabled={disabled}
        render={<Button variant="soft">{title}</Button>}
      />
      <Dialog.Portal>
        <Dialog.Backdrop />
        <Dialog.Popup {...stylex.props(styles.popup)}>
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Description>
            {domains
              ? "Use a domain you manage. Remail will add it to Resend if needed and show the DNS records to publish."
              : "Saving replaces both credentials for all your domains. Use a full-access API key from the same Resend team and the signing secret for this webhook. A wrong secret stops incoming mail."}
          </Dialog.Description>
          <form
            method="post"
            autoComplete="off"
            onSubmit={async (event) => {
              event.preventDefault();
              if (busy || disabled) return;
              const form = event.currentTarget;
              const data = new FormData(form);
              setProblem(undefined);
              setBusy(true);
              const result = domains ? await addDomain(data, domains) : await saveCredentials(data);
              setBusy(false);
              if ("error" in result) {
                setProblem(result);
                const input = result.field && form.elements.namedItem(result.field);
                if (input instanceof HTMLInputElement) input.focus();
                return;
              }
              form.reset();
              setOpen(false);
              onSaved("domain" in result ? result.domain : undefined);
            }}
          >
            <div {...stylex.props(styles.fields)}>
              {(domains ? domainFields : credentialFields).map(({ name, label, placeholder }) => (
                <label key={name} {...stylex.props(styles.label)}>
                  {label}
                  <input
                    {...settingsControlClass}
                    name={name}
                    type={domains ? "text" : "password"}
                    inputMode={name === "name" ? "url" : "text"}
                    placeholder={placeholder}
                    required
                    readOnly={busy}
                    autoComplete="off"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    aria-invalid={problem?.field === name || undefined}
                    aria-describedby={problem?.field === name ? statusId : undefined}
                  />
                </label>
              ))}
              <SettingsStatus
                id={statusId}
                message={problem?.error ?? (busy ? "Saving…" : "")}
                error={Boolean(problem)}
              />
            </div>
            <div {...stylex.props(styles.actions)}>
              <Dialog.Close render={<Button variant="ghost" type="button" disabled={busy}>Cancel</Button>} />
              <Button type="submit" disabled={busy || disabled}>
                {domains ? "Add domain" : "Save credentials"}
              </Button>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
