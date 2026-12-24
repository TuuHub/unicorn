"use client";

import React, { useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Collapse } from "@/components/Collapse";
import { Select } from "@/components/Select";
import { SettingRow } from "@/components/SettingRow";
import { SettingsTabs } from "@/components/SettingsTabs";
import { PageFrame } from "@/components/Shell";
import { Switch } from "@/components/Switch";
import { relativeTime } from "@/lib/date";
import { usePush, type PushState } from "@/lib/push";
import { useNow } from "@/lib/use-now";
import { usePanelActions, usePanelSelector } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, leading, radii, text } from "@/styles/tokens.stylex";
import type { ChannelSummary, NotificationOutboxItem, NotificationPrefs } from "@/types";

const s = stylex.create({
  page: { display: "flex", flexDirection: "column", gap: 32 },
  problem: { color: colors.dangerText },
  form: { paddingBottom: 18, display: "flex", flexDirection: "column", gap: 12, maxWidth: 440 },
  note: { margin: 0, fontSize: text.small, lineHeight: leading.small, color: colors.muted },
  field: { display: "flex", flexDirection: "column", gap: 5, fontSize: text.small, lineHeight: leading.small, fontWeight: 500, color: colors.fg },
  actions: { display: "flex", gap: 8, flexWrap: "wrap" },
  chips: { display: "flex", gap: 6, flexWrap: "wrap" },
  chip: {
    height: 28,
    paddingLeft: 11,
    paddingRight: 11,
    borderWidth: 0,
    borderRadius: radii.pill,
    backgroundColor: { default: colors.control, ":hover": colors.controlHover },
    color: colors.fg2,
    fontSize: text.small,
    fontWeight: 500,
    cursor: "pointer",
    transitionProperty: "background-color, color",
    transitionDuration: "120ms",
  },
  chipOn: { backgroundColor: { default: colors.fg, ":hover": colors.fg }, color: colors.accentFg },
  hours: { display: "flex", alignItems: "center", gap: 8, fontSize: text.small, color: colors.muted },
  message: { display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 16, paddingTop: 11, paddingBottom: 11 },
  messageTitle: { fontSize: text.body, lineHeight: leading.body, fontWeight: 500, color: colors.fg },
  when: { flexShrink: 0, fontSize: text.small, color: colors.muted },
  more: { paddingTop: 8 },
});

type SecretChannel = Exclude<ChannelSummary["id"], "webpush">;

const NAMES: Record<ChannelSummary["id"], string> = { webpush: "This browser", ntfy: "ntfy", telegram: "Telegram", discord: "Discord", email: "Email" };

const CHANNELS: Array<{
  id: SecretChannel;
  about: string;
  note?: string;
  fields: Array<{ name: string; label: string; secret?: boolean; placeholder?: string; optional?: boolean }>;
}> = [
  {
    id: "ntfy",
    about: "Push to your phone with the free ntfy app. No account needed.",
    note: "In the ntfy app, subscribe to this topic. Anyone who knows its name can read the messages, so keep it random.",
    fields: [
      { name: "topic", label: "Topic" },
      { name: "server", label: "Server", placeholder: "https://ntfy.sh", optional: true },
      { name: "token", label: "Access token, for a protected topic", secret: true, optional: true },
    ],
  },
  {
    id: "telegram",
    about: "A message from a bot of your own.",
    note: "Make a bot with @BotFather and send it /start. @userinfobot tells you your chat ID.",
    fields: [
      { name: "botToken", label: "Bot token", secret: true },
      { name: "chatId", label: "Chat ID" },
    ],
  },
  {
    id: "discord",
    about: "A message in a channel of your server.",
    note: "In the channel's settings, open Integrations, then Webhooks, and copy the webhook's address.",
    fields: [{ name: "webhookUrl", label: "Webhook address", secret: true }],
  },
  {
    id: "email",
    about: "Sent through your own Resend account.",
    note: "Send from a domain you verified in Resend.",
    fields: [
      { name: "apiKey", label: "Resend API key", secret: true },
      { name: "from", label: "From", placeholder: "unicorn@yourdomain.com" },
      { name: "to", label: "To", placeholder: "you@example.com" },
    ],
  },
];

const KINDS: Array<[key: "newDeadline" | "deadlineChanged" | "grade" | "notice" | "syncProblem", label: string, hint: string]> = [
  ["newDeadline", "New deadlines", "An assignment, quiz or task with a due date appears."],
  ["deadlineChanged", "Moved deadlines", "A due date changes. You get the old and the new time."],
  ["grade", "Grades", "A mark comes out or changes."],
  ["notice", "Staff posts", "A lecturer or tutor posts on Ed or Moodle."],
  ["syncProblem", "Sync problems", "A site stops syncing, for example when a sign-in runs out."],
];

const REMIND = [
  { hours: 72, label: "3 days" },
  { hours: 48, label: "2 days" },
  { hours: 24, label: "1 day" },
  { hours: 3, label: "3 hours" },
];

const HOURS = Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: `${String(h).padStart(2, "0")}:00` }));

/** How Unicorn reaches the student with the panel closed, and about what. Everything saves at once. */
export default function NotificationsPage() {
  const notifications = usePanelSelector((st) => st.data?.notifications ?? null);
  const timezone = usePanelSelector((st) => st.data?.meta.timezone ?? "");
  return (
    <PageFrame title="Settings" wide={false}>
      <SettingsTabs active="notifications" />
      {notifications ? (
        <div {...stylex.props(s.page)}>
          <section aria-label="Where to reach you">
            <div {...stylex.props(ui.cardHead)}>
              <h2 {...stylex.props(ui.cardTitle)}>Where to reach you</h2>
              <p {...stylex.props(ui.cardSub)}>Turn on at least one.</p>
            </div>
            <Browser others={notifications.subscriptions} />
            {CHANNELS.map((channel) => (
              <Channel key={channel.id} channel={channel} saved={notifications.channels.find((c) => c.id === channel.id)} />
            ))}
          </section>
          <What prefs={notifications.prefs} timezone={timezone} />
          {notifications.outbox.length ? <Sent messages={notifications.outbox} /> : null}
        </div>
      ) : null}
    </PageFrame>
  );
}

const PUSH_HINT: Record<PushState, string> = {
  checking: "A notification from this browser, also with the panel closed.",
  off: "A notification from this browser, also with the panel closed.",
  on: "A notification from this browser, also with the panel closed.",
  unsupported: "This browser can't receive notifications.",
  "home-screen": "Add the panel to your Home Screen from the Share menu, then open it from there and come back here.",
  blocked: "Notifications are blocked for this site. Allow them in the browser's site settings.",
};

function Browser({ others }: { others: Array<{ endpoint: string; label: string | null; createdAt: string }> }) {
  const push = usePush();
  const now = useNow();
  const { postNotificationChannel } = usePanelActions();
  const rest = others.filter((sub) => sub.endpoint !== push.endpoint);
  return (
    <>
      <SettingRow first inline label={NAMES.webpush} hint={PUSH_HINT[push.state]}>
        {push.state === "on" ? <TestButton onTest={() => postNotificationChannel({ channel: "webpush", action: "test" })} /> : null}
        <Switch
          checked={push.state === "on"}
          disabled={push.busy || (push.state !== "on" && push.state !== "off")}
          onChange={(on) => void (on ? push.turnOn() : push.endpoint && push.turnOff(push.endpoint))}
          label="Notifications in this browser"
        />
      </SettingRow>
      {rest.map((sub) => (
        <SettingRow key={sub.endpoint} inline label={sub.label ?? "Another browser"} hint={`Turned on ${relativeTime(sub.createdAt, now.getTime())}.`}>
          <RemoveButton onRemove={() => push.turnOff(sub.endpoint)} name={sub.label ?? "this browser"} />
        </SettingRow>
      ))}
    </>
  );
}

function Channel({ channel, saved }: { channel: (typeof CHANNELS)[number]; saved: ChannelSummary | undefined }) {
  const { postNotificationChannel } = usePanelActions();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const on = Boolean(saved?.configured);
  const name = NAMES[channel.id];
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fields = Object.fromEntries([...new FormData(event.currentTarget)].map(([key, value]) => [key, String(value)]));
    setSaving(true);
    const reply = await postNotificationChannel({ ...fields, channel: channel.id, action: "save" });
    setSaving(false);
    if (reply.ok) setOpen(false);
  };
  return (
    <>
      <SettingRow
        label={name}
        hint={saved?.lastError ? <span {...stylex.props(s.problem)}>The last message didn&apos;t arrive: {saved.lastError}</span> : on ? `On${saved?.hint ? ` · ${saved.hint}` : ""}` : channel.about}
      >
        {on ? <TestButton onTest={() => postNotificationChannel({ channel: channel.id, action: "test" })} /> : null}
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
          {open ? "Close" : on ? "Change" : "Set up"}
        </button>
      </SettingRow>
      <Collapse open={open}>
        <form onSubmit={(event) => void submit(event)} {...stylex.props(s.form)}>
          {channel.note ? <p {...stylex.props(s.note)}>{channel.note}</p> : null}
          {channel.fields.map((field) => (
            <label key={field.name} {...stylex.props(s.field)}>
              {field.label}
              <input
                name={field.name}
                type={field.secret ? "password" : "text"}
                autoComplete="off"
                spellCheck={false}
                required={!field.optional}
                placeholder={field.placeholder}
                defaultValue={field.name === "topic" ? randomTopic() : undefined}
                {...stylex.props(ui.input)}
              />
            </label>
          ))}
          <div {...stylex.props(s.actions)}>
            <button type="submit" disabled={saving} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
              {saving ? "Saving…" : "Save"}
            </button>
            {on ? <RemoveButton onRemove={() => postNotificationChannel({ channel: channel.id, action: "remove" })} name={name} /> : null}
          </div>
        </form>
      </Collapse>
    </>
  );
}

/** A name nobody guesses: the topic is all that protects an ntfy message. */
function randomTopic(): string {
  return `unicorn-${Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function TestButton({ onTest }: { onTest: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void onTest().finally(() => setBusy(false));
      }}
      {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}
    >
      {busy ? "Sending…" : "Send a test"}
    </button>
  );
}

function RemoveButton({ onRemove, name }: { onRemove: () => Promise<unknown>; name: string }) {
  const [armed, setArmed] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        setArmed(!armed);
        if (armed) void onRemove();
      }}
      onBlur={() => setArmed(false)}
      aria-label={armed ? undefined : `Remove ${name}`}
      {...stylex.props(ui.btn, armed ? ui.btnDanger : ui.btnGhost, ui.btnSm)}
    >
      {armed ? "Click again to remove" : "Remove"}
    </button>
  );
}

function What({ prefs, timezone }: { prefs: NotificationPrefs; timezone: string }) {
  const { saveNotificationPrefs } = usePanelActions();
  const save = (change: Partial<NotificationPrefs>) => void saveNotificationPrefs({ ...prefs, ...change });
  const quiet = prefs.quietStart !== null && prefs.quietEnd !== null;
  const remind = (hours: number) =>
    save({ remindHours: prefs.remindHours.includes(hours) ? prefs.remindHours.filter((h) => h !== hours) : [...prefs.remindHours, hours].sort((a, b) => b - a) });
  return (
    <section aria-label="What to tell you">
      <div {...stylex.props(ui.cardHead)}>
        <h2 {...stylex.props(ui.cardTitle)}>What to tell you</h2>
        <p {...stylex.props(ui.cardSub)}>Everything found in one sync comes as one message.</p>
      </div>
      {KINDS.map(([key, label, hint], index) => (
        <SettingRow key={key} first={index === 0} inline label={label} hint={hint}>
          <Switch checked={prefs[key]} onChange={(on) => save({ [key]: on })} label={label} />
        </SettingRow>
      ))}
      <SettingRow label="Reminders" hint="Before a deadline you haven't submitted.">
        <div {...stylex.props(s.chips)}>
          {REMIND.map(({ hours, label }) => (
            <button key={hours} type="button" aria-pressed={prefs.remindHours.includes(hours)} onClick={() => remind(hours)} {...stylex.props(s.chip, prefs.remindHours.includes(hours) && s.chipOn)}>
              {label}
            </button>
          ))}
        </div>
      </SettingRow>
      <SettingRow inline label="Quiet hours" hint={`Messages wait until they end. Times are in ${timezone.replace(/_/g, " ")}.`}>
        <Switch checked={quiet} onChange={(on) => save(on ? { quietStart: 23, quietEnd: 8 } : { quietStart: null, quietEnd: null })} label="Quiet hours" />
      </SettingRow>
      <Collapse open={quiet}>
        <div {...stylex.props(s.hours)}>
          <span>From</span>
          <Select ariaLabel="Quiet hours start" value={String(prefs.quietStart ?? 23)} onChange={(v) => save({ quietStart: Number(v) })} options={HOURS} />
          <span>to</span>
          <Select ariaLabel="Quiet hours end" value={String(prefs.quietEnd ?? 8)} onChange={(v) => save({ quietEnd: Number(v) })} options={HOURS} />
        </div>
      </Collapse>
    </section>
  );
}

const FEW = 5;

function Sent({ messages }: { messages: NotificationOutboxItem[] }) {
  const now = useNow();
  const [all, setAll] = useState(false);
  const shown = all ? messages : messages.slice(0, FEW);
  return (
    <section aria-label="Sent to you">
      <div {...stylex.props(ui.cardHeadRow)}>
        <h2 {...stylex.props(ui.cardTitle)}>Sent to you</h2>
      </div>
      {shown.map((message, index) => {
        const when = relativeTime(message.sent_at ?? message.created_at, now.getTime());
        const failed = message.status === "failed";
        return (
          <div key={message.id} {...stylex.props(s.message, index > 0 && ui.sepTop)}>
            <span {...stylex.props(s.messageTitle)}>{message.title}</span>
            <span {...stylex.props(s.when, failed && s.problem)}>
              {NAMES[message.channel as ChannelSummary["id"]] ?? message.channel} · {failed ? "didn't arrive" : message.status === "pending" ? "waiting" : when}
            </span>
          </div>
        );
      })}
      {messages.length > FEW && !all ? (
        <div {...stylex.props(s.more)}>
          <button type="button" onClick={() => setAll(true)} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
            Show {messages.length - FEW} more
          </button>
        </div>
      ) : null}
    </section>
  );
}
