"use client";

import { useEffect, useRef, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Button } from "@/components/ui/button";
import { Icons } from "@/components/ui/icons";
import { colors, fonts, space } from "@/theme/tokens.stylex";

const styles = stylex.create({
  root: {
    position: "relative",
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[2],
    marginBlockEnd: space[3],
  },
  code: { fontVariantNumeric: "tabular-nums" },
  status: {
    fontSize: fonts.captionSize,
    lineHeight: fonts.captionLine,
    color: colors.textMuted,
  },
});

/** One-click copy for the sign-in code found in a message. */
export function CopyCodeButton({ code }: { code: string }) {
  const [status, setStatus] = useState("");
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async () => {
    window.clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(code);
      setStatus("Code copied");
      timer.current = window.setTimeout(() => setStatus(""), 2000);
    } catch {
      setStatus("Unable to copy. Select the code in the message instead.");
    }
  };

  return (
    <div {...stylex.props(styles.root)}>
      <Button type="button" variant="soft" onClick={() => void copy()}>
        <Icons.copy size={15} />
        <span {...stylex.props(styles.code)}>{`Copy code ${code}`}</span>
      </Button>
      <span role="status" {...stylex.props(styles.status)}>
        {status}
      </span>
    </div>
  );
}
