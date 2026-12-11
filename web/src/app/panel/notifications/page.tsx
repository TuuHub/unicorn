"use client";

import React, { useEffect, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Bell, Send } from "lucide-react";
import { PageFrame } from "@/components/Shell";
import { SettingsTabs } from "@/components/SettingsTabs";
import { relativeTime } from "@/lib/date";
import { usePanelActions, usePanelData } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, radii } from "@/styles/tokens.stylex";
import type { NotificationPrefs } from "@/types";

const SPLIT = "@media (max-width: 960px)";

const s = stylex.create({
  grid: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      [SPLIT]: "minmax(0, 1fr)",
    },
    gap: 16,
    alignItems: "start",
  },
  col: {
    display: "flex",
    flexDirection: "column",
    gap: 14,
    minWidth: 0,
  },
  toggleRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 14,
    paddingTop: 10,
    paddingBottom: 10,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
    cursor: "pointer",
  },
  toggleRowFirst: {
    borderTopWidth: 0,
    paddingTop: 2,
  },
  switchTrack: {
    position: "relative",
    width: 34,
    height: 20,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    padding: 0,
    backgroundColor: colors.control,
    cursor: "pointer",
    flexShrink: 0,
    transitionProperty: "background-color, border-color",
    transitionDuration: "140ms",
  },
  switchTrackOn: {
    backgroundColor: colors.brand,
    borderColor: colors.brand,
  },
  switchThumb: {
    position: "absolute",
    top: 2,
    left: 2,
    width: 14,
    height: 14,
    borderRadius: radii.pill,
    backgroundColor: colors.muted,
    display: "block",
    transform: "translateX(0) scale(0.82)",
    transitionProperty: "transform, background-color",
    transitionDuration: "160ms",
    transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)",
  },
  switchThumbOn: {
    backgroundColor: colors.accentFg,
    transform: "translateX(14px) scale(1)",
  },
  chips: {
    display: "flex",
    gap: 6,
    flexWrap: "wrap",
    marginTop: 8,
    marginBottom: 14,
  },
  chipBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    height: 28,
    paddingLeft: 10,
    paddingRight: 10,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radii.sm,
    backgroundColor: colors.surface,
    color: colors.fg2,
    fontSize: 12,
    fontWeight: 500,
    cursor: "pointer",
    transitionProperty: "background-color, border-color, color",
    transitionDuration: "120ms",
  },
  chipBtnOn: {
    backgroundColor: colors.fg,
    borderColor: colors.fg,
    color: colors.accentFg,
  },
  field: {
    display: "flex",
    flexDirection: "column",
    gap: 5,
    marginTop: 10,
    fontSize: 13,
    fontWeight: 500,
  },
  statusDot: {
    display: "inline-block",
    width: 7,
    height: 7,
    borderRadius: 999,
    flexShrink: 0,
  },
});

function PearlSwitch({ checked, onChange, label }: { checked: boolean; onChange: (next: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      data-pearl-switch
      onClick={() => onChange(!checked)}
      {...stylex.props(s.switchTrack, checked && s.switchTrackOn)}
    >
      <span {...stylex.props(s.switchThumb, checked && s.switchThumbOn)} />
    </button>
  );
}

const REMIND_OPTIONS = [
  { hours: 72, label: "3 days" },
  { hours: 48, label: "2 days" },
  { hours: 24, label: "1 day" },
  { hours: 3, label: "3 hours" },
];

const CHANNEL_META = [
  { id: "ntfy", name: "ntfy", blurb: "Push to your phone with the free ntfy app: subscribe to the same topic in the app. No account needed.", fields: [{ name: "server", label: "Server", placeholder: "https://ntfy.sh" }, { name: "topic", label: "Topic", placeholder: "my-unicorn-alerts" }, { name: "token", label: "Access token (optional)", type: "password", placeholder: "tk_…" }] },
  { id: "telegram", name: "Telegram", blurb: "A message from your own bot. Create one with @BotFather, send it /start, then paste its token and chat id.", fields: [{ name: "botToken", label: "Bot token", type: "password", placeholder: "123456:ABC-…" }, { name: "chatId", label: "Chat ID", placeholder: "123456789" }] },
  { id: "discord", name: "Discord", blurb: "A message in a channel of your server, through a webhook (Channel settings → Integrations → Webhooks).", fields: [{ name: "webhookUrl", label: "Webhook URL", type: "password", placeholder: "https://discord.com/api/webhooks/…" }] },
  { id: "email", name: "Email", blurb: "Sent through Resend from a domain you verified there. Their free plan is plenty.", fields: [{ name: "apiKey", label: "Resend API key", type: "password", placeholder: "re_…" }, { name: "from", label: "From", placeholder: "unicorn@yourdomain.com" }, { name: "to", label: "To", placeholder: "you@example.com" }] },
] as const;

export default function NotificationsPage() {
  const { data } = usePanelData();
  const { saveNotificationPrefs, postNotificationChannel } = usePanelActions();
  const [prefs, setPrefs] = useState<NotificationPrefs | null>(() => data?.notifications.prefs ?? null);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [openChannel, setOpenChannel] = useState<string | null>(null);
  const [pushState, setPushState] = useState<string>("Checking browser support…");
  const [channelBusy, setChannelBusy] = useState<string | null>(null);

  useEffect(() => {
    if (data?.notifications.prefs) setPrefs(data.notifications.prefs);
  }, [data?.notifications.prefs]);

  const dirty = Boolean(data && prefs && JSON.stringify(prefs) !== JSON.stringify(data.notifications.prefs));

  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [dirty]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      setPushState("This browser can’t receive Web Push notifications.");
      return;
    }
    navigator.serviceWorker
      .register("/unicorn-sw.js", { scope: "/panel/" })
      .then((reg) => reg.pushManager.getSubscription())
      .then((sub) => {
        if (Notification.permission === "denied") setPushState("Notifications are blocked in browser site settings.");
        else setPushState(sub ? "On in this browser." : "Off in this browser.");
      })
      .catch(() => setPushState("Web Push unavailable in this context."));
  }, []);

  if (!data || !prefs) return null;
  const nowMs = Date.parse(data.meta.now);
  const channelMap = new Map(data.notifications.channels.map((c) => [c.id, c]));

  const toggleRemind = (hours: number) => {
    setPrefs((cur) => {
      if (!cur) return cur;
      const has = cur.remindHours.includes(hours);
      const next = has ? cur.remindHours.filter((h) => h !== hours) : [...cur.remindHours, hours].sort((a, b) => b - a);
      return { ...cur, remindHours: next };
    });
  };

  const onSavePrefs = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPrefs(true);
    await saveNotificationPrefs(prefs);
    setSavingPrefs(false);
  };

  const quietEnabled = prefs.quietStart !== null && prefs.quietEnd !== null;

  return (
    <PageFrame title="Settings" wide={false}>
      <SettingsTabs active="notifications" />
      <p {...stylex.props(ui.cardSub)} style={{ margin: "-8px 0 20px" }}>
        Unicorn tells you when deadlines appear or move, grades come out, staff post, or your agent writes back. Turn on at least one channel.
      </p>
      <div {...stylex.props(s.grid)}>
        <div {...stylex.props(s.col)}>
          <section {...stylex.props(ui.card)}>
            <div {...stylex.props(ui.cardHeadRow)}>
              <div>
                <h2 {...stylex.props(ui.cardTitle)}>This browser</h2>
                <p {...stylex.props(ui.cardSub)}>
                  A system notification from the panel. On iPhone and iPad, add the panel to your Home Screen first.
                </p>
              </div>
              <span {...stylex.props(ui.muted, ui.small)}>{data.notifications.subscriptions.length > 0 ? "On" : "Off"}</span>
            </div>
            <div {...stylex.props(ui.cardBody)}>
              <p {...stylex.props(ui.muted, ui.small)} style={{ margin: 0 }}>
                {pushState}
              </p>
            </div>
          </section>

          {CHANNEL_META.map((ch) => {
            const summary = channelMap.get(ch.id);
            const configured = Boolean(summary?.configured);
            const expanded = openChannel === ch.id;
            return (
              <section key={ch.id} {...stylex.props(ui.card)}>
                <div {...stylex.props(ui.cardHeadRow)}>
                  <div>
                    <h2 {...stylex.props(ui.cardTitle)}>{ch.name}</h2>
                    <p {...stylex.props(ui.cardSub)}>{ch.blurb}</p>
                  </div>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13, whiteSpace: "nowrap" }}>
                    <span
                      {...stylex.props(s.statusDot)}
                      style={{
                        backgroundColor: summary?.lastError ? "#e5484d" : configured ? "currentColor" : "transparent",
                        boxShadow: !configured && !summary?.lastError ? "inset 0 0 0 1.5px #a3a2ad" : undefined,
                      }}
                    />
                    <span>{configured ? summary?.hint || "On" : "Off"}</span>
                  </span>
                </div>
                <div {...stylex.props(ui.cardBody)}>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() => setOpenChannel(expanded ? null : ch.id)}
                      {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}
                    >
                      {configured ? "Edit settings" : "Set up"}
                    </button>
                    {configured ? (
                      <>
                        <button
                          type="button"
                          disabled={channelBusy === ch.id}
                          onClick={async () => {
                            setChannelBusy(ch.id);
                            await postNotificationChannel({ channel: ch.id, action: "test" });
                            setChannelBusy(null);
                          }}
                          {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}
                        >
                          <Send size={12} />
                          <span>Send test</span>
                        </button>
                        <button
                          type="button"
                          disabled={channelBusy === ch.id}
                          onClick={async () => {
                            setChannelBusy(ch.id);
                            await postNotificationChannel({ channel: ch.id, action: "remove" });
                            setChannelBusy(null);
                          }}
                          {...stylex.props(ui.btn, ui.btnDanger, ui.btnSm)}
                        >
                          Remove
                        </button>
                      </>
                    ) : null}
                  </div>

                  {expanded ? (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const fd = new FormData(e.currentTarget);
                        const fields: Record<string, string> = { channel: ch.id, action: "save" };
                        fd.forEach((v, k) => {
                          fields[k] = String(v);
                        });
                        setChannelBusy(ch.id);
                        const res = await postNotificationChannel(fields);
                        setChannelBusy(null);
                        if (res.ok) setOpenChannel(null);
                      }}
                      style={{ marginTop: 10 }}
                    >
                      {ch.fields.map((f) => (
                        <label key={f.name} {...stylex.props(s.field)}>
                          <span>{f.label}</span>
                          <input
                            name={f.name}
                            type={"type" in f ? f.type : "text"}
                            placeholder={f.placeholder}
                            {...stylex.props(ui.input, ui.inputInset)}
                          />
                        </label>
                      ))}
                      <div style={{ marginTop: 12, display: "flex", gap: 8 }}>
                        <button type="submit" disabled={channelBusy === ch.id} {...stylex.props(ui.btn, ui.btnSm)}>
                          {channelBusy === ch.id ? "Saving…" : `Save ${ch.name}`}
                        </button>
                        <button type="button" onClick={() => setOpenChannel(null)} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
                          Cancel
                        </button>
                      </div>
                    </form>
                  ) : null}
                </div>
              </section>
            );
          })}
        </div>

        <div {...stylex.props(s.col)}>
          <section {...stylex.props(ui.card)}>
            <div {...stylex.props(ui.cardHead)}>
              <h2 {...stylex.props(ui.cardTitle)}>What to tell you</h2>
              <p {...stylex.props(ui.cardSub)}>
                Everything from one sync arrives as one message. Rules decide, not a model, so the same change always gets the same message.
              </p>
            </div>
            <form onSubmit={(e) => void onSavePrefs(e)} {...stylex.props(ui.cardBody)}>
              {(
                [
                  ["newDeadline", "New deadlines", "An assignment, quiz or task with a due date appears."],
                  ["deadlineChanged", "Moved deadlines", "A due date changes, with the old and new time."],
                  ["grade", "Grades", "A mark is released or changes."],
                  ["notice", "Staff posts", "A lecturer or tutor posts on Ed, Moodle or Canvas."],
                  ["syncProblem", "Sync problems", "A source stops syncing, for example when a sign-in expires."],
                  ["agentNote", "Notes from your agent", "Your agent replies to a message you left it, leaves you a note, or adds to one of yours."],
                ] as const
              ).map(([key, title, desc], idx) => (
                <div key={key} onClick={() => setPrefs((p) => (p ? { ...p, [key]: !p[key] } : p))} {...stylex.props(s.toggleRow, idx === 0 && s.toggleRowFirst)}>
                  <div>
                    <div style={{ fontWeight: 500, fontSize: 14 }}>{title}</div>
                    <div {...stylex.props(ui.muted, ui.small)}>{desc}</div>
                  </div>
                  <div onClick={(e) => e.stopPropagation()}>
                    <PearlSwitch checked={prefs[key]} onChange={(val) => setPrefs((p) => (p ? { ...p, [key]: val } : p))} label={title} />
                  </div>
                </div>
              ))}

              <div style={{ marginTop: 14 }}>
                <div style={{ fontSize: 13, fontWeight: 500 }}>Remind me before an unsubmitted deadline</div>
                <div {...stylex.props(s.chips)}>
                  {REMIND_OPTIONS.map((opt) => {
                    const active = prefs.remindHours.includes(opt.hours);
                    return (
                      <button
                        key={opt.hours}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleRemind(opt.hours)}
                        {...stylex.props(s.chipBtn, active && s.chipBtnOn)}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div style={{ marginTop: 8 }}>
                <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 8 }}>Quiet hours ({data.meta.timezone})</div>
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", fontSize: 13 }}>
                  <PearlSwitch
                    checked={quietEnabled}
                    label="Quiet hours"
                    onChange={(on) =>
                      setPrefs((p) => (p ? { ...p, quietStart: on ? 23 : null, quietEnd: on ? 8 : null } : p))
                    }
                  />
                  <span>Hold messages from</span>
                  <select
                    aria-label="Quiet hours start"
                    disabled={!quietEnabled}
                    value={prefs.quietStart ?? 23}
                    onChange={(e) => setPrefs((p) => (p ? { ...p, quietStart: Number(e.target.value) } : p))}
                    {...stylex.props(ui.input, ui.inputInset)}
                    style={{ width: "auto", height: 30 }}
                  >
                    {Array.from({ length: 24 }, (_, h) => (
                      <option key={h} value={h}>
                        {String(h).padStart(2, "0")}:00
                      </option>
                    ))}
                  </select>
                  <span>to</span>
                  <select
                    aria-label="Quiet hours end"
                    disabled={!quietEnabled}
                    value={prefs.quietEnd ?? 8}
                    onChange={(e) => setPrefs((p) => (p ? { ...p, quietEnd: Number(e.target.value) } : p))}
                    {...stylex.props(ui.input, ui.inputInset)}
                    style={{ width: "auto", height: 30 }}
                  >
                    {Array.from({ length: 24 }, (_, h) => (
                      <option key={h} value={h}>
                        {String(h).padStart(2, "0")}:00
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div style={{ marginTop: 16, display: "flex", alignItems: "center", gap: 10 }}>
                <button type="submit" disabled={savingPrefs || !dirty} {...stylex.props(ui.btn, !dirty && ui.btnSecondary)}>
                  {savingPrefs ? "Saving…" : dirty ? "Save changes" : "Saved"}
                </button>
                {dirty && !savingPrefs ? <span {...stylex.props(ui.muted, ui.small)} role="status">You have unsaved changes.</span> : null}
              </div>
            </form>
          </section>

          <section {...stylex.props(ui.card)}>
            <div {...stylex.props(ui.cardHead)}>
              <h2 {...stylex.props(ui.cardTitle)}>Recent messages</h2>
            </div>
            <div {...stylex.props(ui.cardBody)}>
              {data.notifications.outbox.length === 0 ? (
                <div {...stylex.props(ui.empty)}>
                  <Bell size={20} strokeWidth={1.6} style={{ opacity: 0.45 }} />
                  <span>Nothing sent yet. Messages appear here after the next sync that finds something.</span>
                </div>
              ) : (
                data.notifications.outbox.map((msg, idx) => (
                  <div
                    key={msg.id}
                    {...stylex.props(idx > 0 && ui.sepTop)}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 10,
                      padding: "9px 0",
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 500, fontSize: 14 }}>{msg.title}</div>
                      <div {...stylex.props(ui.muted, ui.small)}>
                        {msg.channel} · {relativeTime(msg.sent_at ?? msg.created_at, nowMs)}
                      </div>
                    </div>
                    <span {...stylex.props(ui.badge, msg.status === "sent" ? ui.badgeOk : msg.status === "failed" ? ui.badgeDanger : undefined)}>
                      {msg.status}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      </div>
    </PageFrame>
  );
}
