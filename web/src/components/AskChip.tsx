"use client";

import React from "react";
import { PromptButton, usePromptFor } from "@/components/PromptMenu";

/**
 * A suggested thing to ask the student's agent. The chip shows the short line; what opens in
 * their chat app is the whole prompt from the panel's library (or `prompt`, when the caller built one).
 */
export const AskChip = React.memo(function AskChip({ line, prompt }: { line: string; prompt?: string; align?: "left" | "center" }) {
  const full = usePromptFor(line, prompt);
  return <PromptButton label={line} prompt={full} variant="chip" />;
});
