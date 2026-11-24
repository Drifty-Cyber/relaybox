"use client";

import { useState } from "react";
import { btnSecondaryCls } from "./ui";

export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <button type="button" onClick={copy} className={`${btnSecondaryCls} h-7 px-2 text-xs`}>
      {copied ? "Copied" : label}
    </button>
  );
}
