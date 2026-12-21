"use client";

import React, { useSyncExternalStore, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { SegmentedControl } from "@/components/SegmentedControl";
import { Select } from "@/components/Select";
import { SettingRow } from "@/components/SettingRow";
import { SettingsTabs } from "@/components/SettingsTabs";
import { PageFrame } from "@/components/Shell";
import { Switch } from "@/components/Switch";
import { ASK_APPS } from "@/lib/ask-apps";
import { useSettings, type SettingsPost } from "@/lib/use-settings";
import { usePanelActions, usePanelSelector, usePanelTheme } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, text } from "@/styles/tokens.stylex";
import type { AskClient, SettingsApiPayload } from "@/types";

const s = stylex.create({
  page: { display: "flex", flexDirection: "column", gap: 32 },
  link: {
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    fontSize: text.small,
    color: { default: colors.fg2, ":hover": colors.fg },
    textDecoration: "underline",
    textUnderlineOffset: 3,
    textDecorationColor: colors.faint,
    cursor: "pointer",
  },
  bands: { display: "flex", flexWrap: "wrap", gap: 5, marginTop: 8 },
  days: { width: 84 },
});

const MIN_DAYS = 7;
const MAX_DAYS = 3650;

/** Preferences. Every control saves as soon as it is changed. */
export default function SettingsPage() {
  const { payload, error, reload, post } = useSettings();
  return (
    <PageFrame title="Settings" wide={false}>
      <SettingsTabs active="preferences" />
      <div {...stylex.props(s.page)} data-settings-prefs>
        <Section title="Panel">
          <Theme />
          <AskApp />
        </Section>
        {payload ? (
          <Saved payload={payload} post={post} />
        ) : error ? (
          <div {...stylex.props(ui.empty)}>
            <span>Couldn&apos;t load the rest of your settings.</span>
            <button type="button" onClick={() => void reload(true)} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
              Try again
            </button>
          </div>
        ) : null}
      </div>
    </PageFrame>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title}>
      <div {...stylex.props(ui.cardHeadRow)}>
        <h2 {...stylex.props(ui.cardTitle)}>{title}</h2>
      </div>
      {children}
    </section>
  );
}

function Theme() {
  const { theme, setTheme } = usePanelTheme();
  return (
    <SettingRow first label="Theme" hint="Saved in this browser.">
      <SegmentedControl
        layoutKey="pref-theme"
        value={theme}
        onChange={setTheme}
        ariaLabel="Theme"
        options={[
          { value: "system", label: "System" },
          { value: "light", label: "Light" },
          { value: "dark", label: "Dark" },
        ]}
      />
    </SettingRow>
  );
}

function AskApp() {
  const { saveAskClient } = usePanelActions();
  const askClient = usePanelSelector((st) => st.data?.meta.askClient ?? null);
  return (
    <SettingRow label="Open prompts in" hint="The app that Plan my week and the panel's other prompts open in.">
      <Select
        ariaLabel="Open prompts in"
        value={askClient ?? ""}
        onChange={(v) => void saveAskClient((v || null) as AskClient | null)}
        options={[{ value: "", label: "Ask each time" }, ...ASK_APPS.map((app) => ({ value: app.id as string, label: app.label }))]}
      />
    </SettingRow>
  );
}

const never = () => () => {};
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || null;

function Saved({ payload, post }: { payload: SettingsApiPayload; post: SettingsPost }) {
  const { settings } = payload;
  const here = useSyncExternalStore(never, browserZone, () => null);
  // What was just picked, shown while it saves; the reply replaces it, and a refused save goes back.
  const [picked, setPicked] = useState<Partial<SettingsApiPayload["settings"]>>({});
  const now = { ...settings, ...picked };
  const save = async (path: string, change: Partial<SettingsApiPayload["settings"]>, fields: Record<string, string>) => {
    setPicked((cur) => ({ ...cur, ...change }));
    await post(path, fields);
    setPicked({});
  };
  const saveZone = (timezone: string) => void save("/settings/timezone", { timezone }, { timezone });
  const saveSync = (change: Partial<Pick<SettingsApiPayload["settings"], "retentionDays" | "syncEnabled">>) => {
    const next = { ...now, ...change };
    void save("/settings", change, { retentionDays: String(next.retentionDays), ...(next.syncEnabled ? { syncEnabled: "on" } : {}) });
  };
  const scale = payload.gradeScales.find((g) => g.id === now.gradeScale);
  const zones = [...new Set([...payload.commonTimezones, now.timezone, ...(here ? [here] : [])])];
  return (
    <>
      <Section title="Study">
        <SettingRow
          first
          label="Timezone"
          hint={
            here && here !== now.timezone ? (
              <>
                This browser is in {here}.{" "}
                <button type="button" onClick={() => saveZone(here)} {...stylex.props(s.link)}>
                  Use it
                </button>
              </>
            ) : (
              "Every date and reminder uses it."
            )
          }
        >
          <Select ariaLabel="Timezone" value={now.timezone} onChange={saveZone} options={zones.map((tz) => ({ value: tz, label: tz.replace(/_/g, " ") }))} />
        </SettingRow>
        <SettingRow
          label="Grade scale"
          hint={
            <>
              How Grades names a mark.
              {scale?.bands.length ? (
                <span {...stylex.props(s.bands)}>
                  {scale.bands.map((band) => (
                    <span key={band.label} {...stylex.props(ui.badge)}>
                      {band.label}
                      {band.min ? ` ${band.min}+` : ""}
                    </span>
                  ))}
                </span>
              ) : null}
            </>
          }
        >
          <Select
            ariaLabel="Grade scale"
            value={now.gradeScale}
            onChange={(gradeScale) => void save("/settings/grade-scale", { gradeScale }, { gradeScale })}
            options={payload.gradeScales.map((g) => ({ value: g.id, label: g.name }))}
          />
        </SettingRow>
      </Section>
      <Section title="Sync">
        <SettingRow first inline label="Check your sites every hour" hint="When it's off, nothing new arrives until you sync by hand.">
          <Switch checked={now.syncEnabled} onChange={(syncEnabled) => saveSync({ syncEnabled })} label="Check your sites every hour" />
        </SettingRow>
        <SettingRow label="Keep old posts and deadlines for" hint="After that they leave the panel. Units and grades stay.">
          <Days value={now.retentionDays} onSave={(retentionDays) => saveSync({ retentionDays })} />
        </SettingRow>
      </Section>
    </>
  );
}

/** Saved when the field is left or Enter is pressed, never while typing. */
function Days({ value, onSave }: { value: number; onSave: (days: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const days = Math.round(Number(draft));
    setDraft(null);
    if (draft.trim() && Number.isFinite(days) && days !== value) onSave(Math.min(MAX_DAYS, Math.max(MIN_DAYS, days)));
  };
  return (
    <>
      <input
        type="number"
        inputMode="numeric"
        min={MIN_DAYS}
        max={MAX_DAYS}
        value={draft ?? value}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") setDraft(null);
        }}
        aria-label="Days to keep old posts and deadlines"
        {...stylex.props(ui.input, ui.tabular, s.days)}
      />
      <span {...stylex.props(ui.muted, ui.small)}>days</span>
    </>
  );
}
