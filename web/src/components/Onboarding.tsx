"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import * as stylex from "@stylexjs/stylex";
import { ArrowRight, Check } from "lucide-react";
import { PasteStep, PromptStep, StaffOffer, useImportApi } from "@/components/MemoryImport";
import { usePanelData } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, text, leading, tracking } from "@/styles/tokens.stylex";

// The first thing a student sees once unicorn is set up and memory is still empty (ADR-0062):
// three steps that fill memory from the AI they already use. It leaves when their profile has
// entries and nothing waits for review, or when they say "Not now".

const DISMISS_KEY = "unicorn.onboarding.dismissed";

export function Onboarding() {
  const { data } = usePanelData();
  const [dismissed, setDismissed] = useState(true);

  useEffect(() => {
    try {
      setDismissed(window.localStorage.getItem(DISMISS_KEY) === "1");
    } catch {
      setDismissed(false);
    }
  }, []);

  if (!data || dismissed) return null;
  const profile = data.memory.stores.find((store) => store.target === "user")?.items.length ?? 0;
  return <OnboardingInner profile={profile} onDismiss={() => {
    try {
      window.localStorage.setItem(DISMISS_KEY, "1");
    } catch {}
    setDismissed(true);
  }} />;
}

function OnboardingInner({ profile, onDismiss }: { profile: number; onDismiss: () => void }) {
  const { api, pending, setPending } = useImportApi();
  if (!api || (profile > 0 && pending.length === 0)) return null;

  return (
    <section aria-label="Get started" {...stylex.props(ui.frame, s.frame)}>
      <header {...stylex.props(s.head)}>
        <h2 {...stylex.props(s.title)}>Teach Unicorn who you are</h2>
        <span {...stylex.props(s.sub)}>Three steps, about two minutes. Nothing is saved until you check it.</span>
        <button type="button" onClick={onDismiss} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm, s.later)}>
          Not now
        </button>
      </header>
      <div {...stylex.props(ui.inset, s.body)}>
        <PromptStep api={api} n={1} />
        <PasteStep api={api} n={2} onPasted={(r) => setPending(r.pending)} />
        <div {...stylex.props(s.step)}>
          <span {...stylex.props(s.stepNo)} aria-hidden>
            3
          </span>
          <div {...stylex.props(s.stepBody)}>
            <h3 {...stylex.props(s.stepTitle)}>Check each line and keep what is true</h3>
            {pending.length ? (
              <div {...stylex.props(s.row)}>
                <Link href="/panel/memory/" {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
                  Check {pending.length} entr{pending.length === 1 ? "y" : "ies"}
                  <ArrowRight size={13} aria-hidden />
                </Link>
                <span {...stylex.props(ui.muted, ui.small)}>On the Memory page, where you can edit or undo any of them later.</span>
              </div>
            ) : (
              <p {...stylex.props(s.stepText)}>The entries show up on the Memory page. Your agent reads them from its next chat on.</p>
            )}
          </div>
        </div>
        <StaffOffer count={api.staffSeen} onStaged={setPending} />
        {profile > 0 && pending.length === 0 ? (
          <p {...stylex.props(s.done)}>
            <Check size={13} aria-hidden /> Done.
          </p>
        ) : null}
      </div>
    </section>
  );
}

const s = stylex.create({
  frame: {
    marginBottom: 16,
    padding: 6,
  },
  head: {
    display: "flex",
    alignItems: "baseline",
    flexWrap: "wrap",
    columnGap: 10,
    rowGap: 2,
    paddingTop: 6,
    paddingBottom: 10,
    paddingInline: 12,
  },
  title: {
    margin: 0,
    fontSize: text.title,
    fontWeight: 600,
    letterSpacing: tracking.title,
    color: colors.fg,
  },
  sub: {
    fontSize: text.small,
    color: colors.muted,
  },
  later: {
    marginLeft: "auto",
  },
  body: {
    display: "flex",
    flexDirection: "column",
    gap: 22,
    padding: 18,
  },
  step: {
    display: "grid",
    gridTemplateColumns: "22px minmax(0, 1fr)",
    columnGap: 12,
    alignItems: "start",
  },
  stepNo: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 22,
    height: 22,
    borderRadius: "50%",
    backgroundColor: colors.control,
    color: colors.fg,
    fontSize: text.caption,
    fontWeight: 500,
  },
  stepBody: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    minWidth: 0,
  },
  stepTitle: {
    margin: 0,
    fontSize: text.body,
    fontWeight: 500,
    lineHeight: leading.body,
    color: colors.fg,
  },
  stepText: {
    margin: 0,
    fontSize: text.small,
    lineHeight: 1.5,
    color: colors.fg2,
  },
  row: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
  },
  done: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    margin: 0,
    fontSize: text.small,
    color: colors.fg2,
  },
});
