"use client";

import { useEffect, useRef, useState } from "react";
import { Autocomplete } from "@base-ui/react/autocomplete";
import * as stylex from "@stylexjs/stylex";
import { Icons } from "@/components/ui/icons";
import { settingsControlStyle } from "@/components/settings/settings-ui";
import {
  isValidEmail,
  joinAddresses,
  parseAddress,
  splitAddresses,
  takeAddresses,
} from "@/lib/mail/addresses";
import {
  formatRecipient,
  recipientAtCaret,
  recipientSuggestions,
} from "@/lib/mail/recipient-autocomplete";
import type { Address } from "@/lib/mail/types";
import { colors, elevation, fonts, radius, space } from "@/theme/tokens.stylex";

const styles = stylex.create({
  row: {
    display: "flex",
    alignItems: "center",
    gap: space[3],
    minHeight: 36,
  },
  rowCompact: { minHeight: 28 },
  label: {
    flexShrink: 0,
    width: 28,
    fontSize: fonts.captionSize,
    lineHeight: fonts.captionLine,
    color: colors.textMuted,
    fontWeight: 500,
  },
  chips: {
    flex: 1,
    minWidth: 0,
    minHeight: 40,
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
    ":focus-within": {
      outlineStyle: "solid",
      outlineWidth: 2,
      outlineColor: colors.text,
      outlineOffset: 2,
    },
    "@media (max-width: 640px)": { minHeight: 44 },
  },
  chip: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    maxWidth: "100%",
    height: 24,
    paddingInlineStart: space[2],
    paddingInlineEnd: 4,
    borderRadius: radius.full,
    backgroundColor: colors.surfaceActive,
    color: colors.text,
    fontSize: fonts.captionSize,
  },
  chipInvalid: {
    color: colors.danger,
    textDecorationLine: "underline",
    textDecorationStyle: "wavy",
  },
  chipText: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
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
  field: {
    flex: 1,
    minWidth: 80,
    minHeight: 30,
    borderWidth: 0,
    paddingInline: 0,
    paddingBlock: space[1],
    backgroundColor: "transparent",
    color: colors.text,
    fontFamily: "inherit",
    fontSize: fonts.uiSize,
    outline: "none",
    "::placeholder": { color: colors.textFaint, fontWeight: 450 },
    "@media (max-width: 640px)": { fontSize: "16px" },
  },
  positioner: { zIndex: 10001 },
  list: {
    width: "min(max(240px, var(--anchor-width)), var(--available-width))",
    maxHeight: "min(264px, var(--available-height))",
    overflowY: "auto",
    overscrollBehavior: "contain",
    padding: space[1],
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    backgroundImage: colors.raised,
    boxShadow: elevation.overlay,
  },
  option: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    minHeight: 44,
    paddingInline: space[3],
    paddingBlock: space[2],
    borderRadius: radius.sm,
    cursor: "pointer",
    fontSize: fonts.uiSize,
    lineHeight: fonts.uiLine,
    overflowWrap: "anywhere",
    color: colors.text,
    "[data-highlighted]": {
      backgroundColor: colors.surfaceActive,
      outlineStyle: "solid",
      outlineWidth: 2,
      outlineOffset: -2,
      outlineColor: colors.text,
    },
  },
  name: { fontWeight: 550 },
});

/** Both composers group their To, Cc and Bcc rows as siblings. */
function otherRecipients(row: HTMLDivElement | null) {
  const fields = row?.parentElement?.querySelectorAll<HTMLElement>(":scope > [data-address-field]");
  return Array.from(fields ?? []).flatMap((field) =>
    field === row ? [] : splitAddresses(field.dataset.addressField),
  );
}

function useContacts(enabled: boolean) {
  const [contacts, setContacts] = useState<Address[] | null>(null);
  useEffect(() => {
    if (!enabled || contacts) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const response = await fetch("/api/mail/contacts?account=hosted", { cache: "no-store", signal });
      if (!response.ok) return;
      const data = await response.json();
      if (!signal.aborted && Array.isArray(data?.contacts)) {
        setContacts(data.contacts.filter((item: Address) =>
          typeof item?.email === "string" && isValidEmail(item.email) && typeof item.name === "string",
        ));
      }
    }
    // Suggestions are optional. Manual entry remains available offline.
    void load().catch(() => {});
    return () => controller.abort();
  }, [enabled, contacts]);
  return contacts ?? [];
}

/** The recipients of one header, one chip per person. */
export function AddressField({
  id,
  label,
  value,
  placeholder,
  compact = false,
  extra,
  errorId,
  inputRef,
  tabIndex,
  onChange,
  onEdit,
}: {
  id: string;
  label: string;
  value: string;
  placeholder: string;
  compact?: boolean;
  extra?: React.ReactNode;
  errorId?: string;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  tabIndex?: number;
  onChange: (value: string) => void;
  onEdit?: () => void;
}) {
  const addresses = splitAddresses(value);
  const row = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const highlighted = useRef<Address | undefined>(undefined);
  const [peers, setPeers] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [caret, setCaret] = useState(0);
  const [show, setShow] = useState(false);
  const token = recipientAtCaret(draft, caret);
  const contacts = useContacts(show && !!token.query);
  const matches = recipientSuggestions(contacts, token, [...addresses, ...peers]);
  const open = show && matches.length > 0;

  const take = (raw: string, finish = false, cursor = raw.length) => {
    // Leave a list being edited in the middle intact until selection or blur.
    const { committed, rest } = cursor < raw.length && !finish
      ? { committed: [], rest: raw }
      : takeAddresses(raw, finish);
    if (committed.length) {
      const others = new Set(otherRecipients(row.current).map((item) => parseAddress(item).email.toLowerCase()));
      const additions = committed.filter((item) => !others.has(parseAddress(item).email.toLowerCase()));
      onChange(joinAddresses([...addresses, ...additions]));
    }
    setDraft(rest);
    setCaret(Math.min(cursor, rest.length));
    setShow(!finish && !!rest);
  };

  const select = (recipient: string) => {
    onEdit?.();
    take(`${token.before}${recipient}, ${token.after}`, true);
  };

  return (
    <div ref={row} data-address-field={value} {...stylex.props(styles.row, compact && styles.rowCompact)}>
      <label htmlFor={id} {...stylex.props(styles.label)}>
        {label}
      </label>
      <div ref={anchor} {...stylex.props(settingsControlStyle, styles.chips)}>
        {addresses.map((address, index) => {
          const valid = isValidEmail(parseAddress(address).email);
          return (
            <span
              key={`${address}-${index}`}
              {...stylex.props(styles.chip, !valid && styles.chipInvalid)}
            >
              <span {...stylex.props(styles.chipText)} title={address}>
                {address}
              </span>
              {valid ? null : <span className="sr-only">, not a valid address</span>}
              <button
                type="button"
                {...stylex.props(styles.chipRemove)}
                aria-label={`Remove ${address}`}
                onClick={() => {
                  onEdit?.();
                  onChange(addresses.filter((_, item) => item !== index).join(", "));
                }}
              >
                <Icons.close size={10} />
              </button>
            </span>
          );
        })}
        <Autocomplete.Root<Address>
          name={id}
          items={matches}
          filter={null}
          itemToStringValue={formatRecipient}
          open={open}
          onOpenChange={setShow}
          autoHighlight="always"
          keepHighlight
          onItemHighlighted={(item) => { highlighted.current = item; }}
          value={draft}
          onValueChange={(next, details) => {
            if (details.reason === "item-press") select(next);
            if (details.reason === "input-change") {
              onEdit?.();
              const input = details.event.target as HTMLInputElement;
              take(next, false, input.selectionStart ?? next.length);
            }
          }}
        >
          <Autocomplete.Input
            id={id}
            ref={inputRef}
            tabIndex={tabIndex}
            data-suppress-focus-ring
            data-border-focus=""
            {...stylex.props(styles.field)}
            type="text"
            inputMode="email"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-invalid={errorId ? true : undefined}
            aria-describedby={errorId}
            placeholder={addresses.length === 0 ? placeholder : undefined}
            onFocus={() => setPeers(otherRecipients(row.current))}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? draft.length)}
            onPaste={(event) => {
              // A text input drops line breaks, running pasted addresses together.
              const pasted = event.clipboardData.getData("text");
              if (!/[\r\n]/.test(pasted.trim())) return;
              event.preventDefault();
              onEdit?.();
              const { selectionStart, selectionEnd } = event.currentTarget;
              take(draft.slice(0, selectionStart ?? caret) + pasted + draft.slice(selectionEnd ?? caret), true);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) {
                event.preventBaseUIHandler();
                return;
              }
              if (event.key === "Enter" || (event.key === "Tab" && !event.shiftKey)) {
                if (open && event.key === "Enter") return; // Base UI selects the active item.
                if (draft.trim()) {
                  event.preventDefault();
                  if (open) select(formatRecipient(highlighted.current ?? matches[0]));
                  else take(draft, true);
                }
                return;
              }
              if (event.key === "Backspace" && !draft && addresses.length) {
                onEdit?.();
                onChange(addresses.slice(0, -1).join(", "));
              }
            }}
            onBlur={() => {
              setShow(false);
              if (draft.trim()) take(draft, true);
            }}
          />
          <Autocomplete.Portal>
            <Autocomplete.Positioner
              anchor={anchor}
              side={compact ? "top" : "bottom"}
              align="start"
              sideOffset={6}
              {...stylex.props(styles.positioner)}
            >
              <Autocomplete.Popup>
                <Autocomplete.List aria-label="Suggested recipients" {...stylex.props(styles.list)}>
                  {(item: Address) => (
                    <Autocomplete.Item key={item.email} value={item} {...stylex.props(styles.option)}>
                      {item.name && <bdi {...stylex.props(styles.name)}>{item.name}</bdi>}
                      <bdi dir="ltr">{item.email}</bdi>
                    </Autocomplete.Item>
                  )}
                </Autocomplete.List>
              </Autocomplete.Popup>
            </Autocomplete.Positioner>
          </Autocomplete.Portal>
          <span role="status" className="sr-only">
            {open ? `${matches.length} ${matches.length === 1 ? "suggestion" : "suggestions"}` : ""}
          </span>
        </Autocomplete.Root>
      </div>
      {extra}
    </div>
  );
}
