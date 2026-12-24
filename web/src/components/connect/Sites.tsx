"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown, ExternalLink, RefreshCw } from "lucide-react";
import { Collapse } from "@/components/Collapse";
import { SegmentedControl } from "@/components/SegmentedControl";
import { Switch } from "@/components/Switch";
import { InlineMarkdown } from "@/lib/markdown";
import { relativeTime } from "@/lib/date";
import { useSettings, type SettingsPost, type SettingsReply } from "@/lib/use-settings";
import { usePanelActions, usePanelSync } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, radii, text, leading } from "@/styles/tokens.stylex";
import type { MoodleWindow, SettingsApiPayload, SettingsSourceItem } from "@/types";

const s = stylex.create({
  notice: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 12,
    marginTop: 12,
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 14,
    paddingRight: 8,
    borderRadius: radii.md,
    backgroundColor: colors.surface2,
    fontSize: text.small,
    lineHeight: leading.small,
    color: colors.fg2,
  },
  site: { scrollMarginTop: 72, paddingTop: 14, paddingBottom: 14 },
  head: { display: "flex", alignItems: "center", gap: 12 },
  name: { margin: 0, fontSize: text.body, lineHeight: leading.body, fontWeight: 500, color: colors.fg },
  titleCol: { flex: 1, minWidth: 0 },
  state: { display: "flex", alignItems: "center", gap: 6, marginTop: 1, fontSize: text.small, lineHeight: leading.small, color: colors.muted, fontVariantNumeric: "tabular-nums" },
  chevron: { transitionProperty: "transform", transitionDuration: "140ms" },
  chevronOpen: { transform: "rotate(180deg)" },
  dot: { width: 7, height: 7, borderRadius: radii.pill, flexShrink: 0 },
  below: { marginTop: 8 },
  box: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 10,
    paddingRight: 10,
    borderRadius: radii.sm,
    fontSize: text.small,
    lineHeight: leading.small,
  },
  boxOk: { backgroundColor: colors.successSoft, color: colors.successText },
  boxBad: { backgroundColor: colors.dangerSoft, color: colors.dangerText },
  panel: { display: "flex", flexDirection: "column", gap: 14, maxWidth: 520, paddingTop: 14, paddingBottom: 2 },
  form: { display: "flex", flexDirection: "column", alignItems: "stretch", gap: 12 },
  field: { display: "flex", flexDirection: "column", gap: 5 },
  label: { fontSize: text.small, lineHeight: leading.small, fontWeight: 500, color: colors.fg },
  hint: { margin: 0, fontSize: text.small, lineHeight: leading.small, color: colors.muted },
  link: { color: colors.fg, textDecoration: "underline", textUnderlineOffset: 3, textDecorationColor: colors.faint },
  actions: { display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 },
  foot: { display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, marginTop: 14, maxWidth: 520 },
  sync: { display: "inline-flex", alignItems: "center", gap: 8, marginRight: "auto", fontSize: text.small, color: colors.fg2 },
  spin: { animationName: "spin", animationDuration: "800ms", animationTimingFunction: "linear", animationIterationCount: "infinite" },
});

const dot = stylex.create({
  ok: { backgroundColor: colors.success },
  warn: { backgroundColor: colors.warning },
  bad: { backgroundColor: colors.danger },
  idle: { backgroundColor: colors.faint },
});

/** The three sites Unicorn reads, and signing in to each. */
export function Sites() {
  const { payload, error, reload, post, busy } = useSettings();
  const { syncNow } = usePanelActions();
  const { syncing } = usePanelSync();
  const lastSync = payload?.lastCycle.at;
  const connected = payload?.sources.some((site) => site.configured);

  return (
    <section aria-label="Your sites">
      <div {...stylex.props(ui.cardHeadRow)}>
        <h2 {...stylex.props(ui.cardTitle)}>Your sites</h2>
        {connected ? (
          <button
            type="button"
            onClick={() => void syncNow()}
            disabled={syncing}
            title={lastSync ? `Last synced ${relativeTime(lastSync, Date.now())}` : "Not synced yet"}
            {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}
          >
            <RefreshCw size={12.5} strokeWidth={1.7} aria-hidden="true" {...stylex.props(syncing && s.spin)} />
            {syncing ? "Syncing…" : "Sync now"}
          </button>
        ) : null}
      </div>
      {payload ? (
        <>
          {connected && !payload.schedulerRunning ? (
            <div role="status" {...stylex.props(s.notice)}>
              <span>Hourly sync is off, so nothing new arrives by itself.</span>
              <button type="button" disabled={busy !== null} onClick={() => void post("/settings/start-scheduler")} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
                Turn on
              </button>
            </div>
          ) : null}
          {payload.sources.map((site, index) => (
            <Site key={site.id} site={site} first={index === 0} payload={payload} post={post} busy={busy} reload={reload} />
          ))}
        </>
      ) : error ? (
        <div role="alert" {...stylex.props(ui.empty)}>
          {error}
          <button type="button" onClick={() => void reload()} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
            Try again
          </button>
        </div>
      ) : (
        <div {...stylex.props(ui.empty)}>Loading…</div>
      )}
    </section>
  );
}

function Site({
  site,
  first,
  payload,
  post,
  busy,
  reload,
}: {
  site: SettingsSourceItem;
  first: boolean;
  payload: SettingsApiPayload;
  post: SettingsPost;
  busy: string | null;
  reload: () => Promise<void>;
}) {
  const { syncNow } = usePanelActions();
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [removing, setRemoving] = useState(false);
  const path = `/settings/sources/${site.id}`;
  const failed = site.okta?.state === "blocked" ? site.okta.message : site.errorText;
  const broken = Boolean(failed) || site.needsReentry;

  // /panel/connect/#moodle opens that site.
  useEffect(() => {
    if (window.location.hash === `#${site.id}`) setOpen(true);
  }, [site.id]);

  const show = (reply: SettingsReply) => {
    if (reply.cardResult) setResult({ ok: reply.cardResult.ok, text: reply.cardResult.text });
    else setResult(reply.ok ? null : { ok: false, text: reply.error ?? "That didn't work. Try again." });
  };
  /** Signed in: close the form and read the site at once, instead of at the next hour. */
  const signedIn = () => {
    setOpen(false);
    void syncNow();
  };
  const signIn = async (action: string, fields: Record<string, string>) => {
    const reply = await post(action, fields, { quiet: true });
    show(reply);
    if (reply.ok) signedIn();
  };
  const signOut = async () => {
    if (!removing) return setRemoving(true);
    setRemoving(false);
    show(await post(`${path}/disconnect`));
  };

  return (
    <article id={site.id} {...stylex.props(s.site, !first && ui.sepTop)}>
      <div {...stylex.props(s.head)}>
        <div {...stylex.props(s.titleCol)}>
          <h3 {...stylex.props(s.name)}>{site.label}</h3>
          {site.configured ? (
            <div {...stylex.props(s.state)}>
              <span aria-hidden="true" {...stylex.props(s.dot, dot[site.state.tone])} />
              <span {...stylex.props(ui.truncate)}>{site.state.text}</span>
            </div>
          ) : (
            <div {...stylex.props(s.state)}>{site.description}</div>
          )}
        </div>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} {...stylex.props(ui.btn, site.configured && !broken ? ui.btnGhost : ui.btnSecondary, ui.btnSm)}>
          {broken ? "Sign in again" : site.configured ? "Manage" : "Sign in"}
          <ChevronDown size={13} strokeWidth={1.8} aria-hidden="true" {...stylex.props(s.chevron, open && s.chevronOpen)} />
        </button>
      </div>

      {result ? (
        <div role={result.ok ? "status" : "alert"} {...stylex.props(s.below, s.box, result.ok ? s.boxOk : s.boxBad)}>
          {result.text}
        </div>
      ) : failed ? (
        <div {...stylex.props(s.below, s.box, s.boxBad)}>{failed}</div>
      ) : null}

      <Collapse open={open}>
        <div {...stylex.props(s.panel)}>
          {site.id === "moodle" ? (
            <MoodleForms site={site} hasWindow={payload.hasRemoteBrowser} busy={busy !== null} signIn={signIn} post={post} onDone={() => void reload().then(signedIn)} />
          ) : (
            <FieldsForm site={site} busy={busy !== null} signIn={signIn} />
          )}
        </div>
        {site.configured ? (
          <div {...stylex.props(s.foot)}>
            <span {...stylex.props(s.sync)}>
              <Switch checked={site.enabled} disabled={busy !== null} label={`Sync ${site.label}`} onChange={(on) => void post(`${path}/enabled`, { enabled: on ? "1" : "0" })} />
              {site.enabled ? "Syncs every hour" : "Paused"}
            </span>
            <button type="button" disabled={busy !== null} onClick={() => void post(`${path}/test`, {}, { quiet: true }).then(show)} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
              {busy === `${path}/test` ? "Testing…" : "Test"}
            </button>
            {site.stored ? (
              <button type="button" disabled={busy !== null} onClick={() => void signOut()} onBlur={() => setRemoving(false)} {...stylex.props(ui.btn, ui.btnDanger, ui.btnSm)}>
                {removing ? "Click again to sign out" : "Sign out"}
              </button>
            ) : (
              <span {...stylex.props(s.hint)}>Set as a secret on your server</span>
            )}
          </div>
        ) : null}
      </Collapse>
    </article>
  );
}

type SignIn = (path: string, fields: Record<string, string>) => Promise<void>;

const values = (form: HTMLFormElement) => Object.fromEntries([...new FormData(form)].map(([key, value]) => [key, String(value)]));

function Field({ id, label, hint, ...input }: { id: string; label: string; hint?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div {...stylex.props(s.field)}>
      <label htmlFor={id} {...stylex.props(s.label)}>
        {label}
      </label>
      <input id={id} spellCheck={false} autoCapitalize="off" autoComplete="off" {...input} {...stylex.props(ui.input)} />
      {hint ? <p {...stylex.props(s.hint)}>{hint}</p> : null}
    </div>
  );
}

/** The fields a site asks for: Ed's token, OnTrack's address, or Moodle's cookie. */
function FieldsForm({ site, busy, signIn }: { site: SettingsSourceItem; busy: boolean; signIn: SignIn }) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void signIn(`/settings/sources/${site.id}`, values(e.currentTarget));
      }}
      {...stylex.props(s.form)}
    >
      <p {...stylex.props(s.hint)}>
        <InlineMarkdown text={site.instructions} />{" "}
        <a href={site.instructionsUrl} target="_blank" rel="noopener noreferrer" {...stylex.props(s.link)}>
          {site.id === "ed" ? "Make one on Ed" : "Guide"}
        </a>
      </p>
      {site.fields.map((field) => (
        <Field
          key={field.key}
          id={`${site.id}-${field.key}`}
          name={field.key}
          label={field.label}
          type={field.type}
          defaultValue={field.type === "password" ? undefined : site.prefill[field.key]}
          placeholder={site.id === "ed" && site.stored ? "Saved. Paste a new one to replace it." : field.placeholder}
        />
      ))}
      <div {...stylex.props(s.actions)}>
        <button type="submit" disabled={busy} {...stylex.props(ui.btn, ui.btnSm)}>
          {busy ? "Checking…" : site.configured ? "Save" : "Sign in"}
        </button>
      </div>
    </form>
  );
}

type Method = "okta" | "window" | "cookie";

/** Moodle has up to three ways in; one form shows at a time. */
function MoodleForms({ site, hasWindow, busy, signIn, post, onDone }: { site: SettingsSourceItem; hasWindow: boolean; busy: boolean; signIn: SignIn; post: SettingsPost; onDone: () => void }) {
  // Until an address is saved nobody knows whether the school uses Okta, so it is offered.
  const okta = site.usesOkta || !site.prefill.baseUrl;
  const methods: Array<{ value: Method; label: string }> = [
    ...(okta ? [{ value: "okta" as const, label: "Okta" }] : []),
    ...(hasWindow ? [{ value: "window" as const, label: "Moodle’s own page" }] : []),
    { value: "cookie", label: "Session cookie" },
  ];
  const [picked, setPicked] = useState<Method | null>(null);
  const method = picked ?? methods[0]!.value;
  const saved = site.okta !== null && site.okta.state !== "off";
  return (
    <>
      {methods.length > 1 ? <SegmentedControl value={method} onChange={setPicked} ariaLabel="How to sign in to Moodle" options={methods} /> : null}
      {method === "okta" ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void signIn("/settings/sources/moodle/okta", values(e.currentTarget));
          }}
          {...stylex.props(s.form)}
        >
          <Address site={site} />
          <Field id="okta-username" name="oktaUsername" label="Okta username" autoComplete="username" placeholder={saved ? "Saved. Type to replace it." : "you@student.example.edu"} />
          <Field id="okta-password" name="oktaPassword" label="Okta password" type="password" autoComplete="current-password" placeholder={saved ? "Saved. Type to replace it." : undefined} />
          <Field
            id="okta-totp"
            name="oktaTotpSecret"
            label="Authenticator setup key"
            type="password"
            placeholder={saved ? "Saved. Paste to replace it." : undefined}
            hint="The key behind the QR code you scanned to set up Google Authenticator. With it Unicorn makes the codes and signs in again by itself."
          />
          <div {...stylex.props(s.actions)}>
            <button type="submit" disabled={busy} {...stylex.props(ui.btn, ui.btnSm)}>
              {busy ? "Signing in…" : "Sign in"}
            </button>
            <span {...stylex.props(s.hint)}>Kept encrypted on your own server.</span>
          </div>
        </form>
      ) : method === "window" ? (
        <WindowForm site={site} post={post} onDone={onDone} />
      ) : (
        <FieldsForm site={site} busy={busy} signIn={signIn} />
      )}
    </>
  );
}

function Address({ site }: { site: SettingsSourceItem }) {
  return <Field id="moodle-address" name="baseUrl" type="url" label="Moodle address" defaultValue={site.prefill.baseUrl} placeholder="https://moodle.example.edu" />;
}

const WINDOW = "/settings/sources/moodle/sign-in";
const CHECK_MS = 4_000;

/** Signing in on Moodle's own page, in a browser that runs on the student's server. */
function WindowForm({ site, post, onDone }: { site: SettingsSourceItem; post: SettingsPost; onDone: () => void }) {
  const [state, setState] = useState<MoodleWindow>({ state: "none" });
  const [starting, setStarting] = useState(false);
  const done = useRef(onDone);
  done.current = onDone;

  const check = useCallback(async () => {
    const reply = await fetch(WINDOW, { credentials: "same-origin", headers: { accept: "application/json" } })
      .then((res) => res.json() as Promise<SettingsReply>)
      .catch(() => null);
    if (!reply?.signIn) return;
    setState(reply.signIn);
    if (reply.signIn.state === "done") done.current();
  }, []);

  // A window opened before this page was reloaded is still there.
  useEffect(() => void check(), [check]);
  const waiting = state.state === "waiting";
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void check(), CHECK_MS);
    return () => clearInterval(timer);
  }, [check, waiting]);

  if (state.state === "waiting") {
    return (
      <div {...stylex.props(s.form)}>
        <p role="status" {...stylex.props(s.hint)}>
          {state.seen === "rejected"
            ? "You are signed in there, but Moodle ties that session to that window, so Unicorn can’t use it. Try another way to sign in."
            : `Sign in on Moodle’s page in the new tab. This page notices by itself. The window closes ${state.closesIn}.`}
        </p>
        <div {...stylex.props(s.actions)}>
          <a href={state.liveViewUrl} target="_blank" rel="noopener noreferrer" {...stylex.props(ui.btn, ui.btnSm)}>
            Open Moodle
            <ExternalLink size={12} strokeWidth={1.8} aria-hidden="true" />
          </a>
          <button type="button" onClick={() => void post(`${WINDOW}/cancel`, {}, { quiet: true }).then(() => setState({ state: "none" }))} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
            Cancel
          </button>
        </div>
      </div>
    );
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setStarting(true);
        void post(WINDOW, values(e.currentTarget), { quiet: true }).then((reply) => {
          setStarting(false);
          setState(reply.signIn ?? { state: "failed", error: reply.error ?? "The window didn’t open. Try again." });
        });
      }}
      {...stylex.props(s.form)}
    >
      <p {...stylex.props(s.hint)}>For schools without Okta. Moodle opens in a browser on your server, and you sign in there as usual. Your password never passes through Unicorn.</p>
      {state.state === "failed" ? (
        <div role="alert" {...stylex.props(s.box, s.boxBad)}>
          {state.error}
        </div>
      ) : null}
      <Address site={site} />
      <div {...stylex.props(s.actions)}>
        <button type="submit" disabled={starting} {...stylex.props(ui.btn, ui.btnSm)}>
          {starting ? "Starting…" : "Start"}
        </button>
      </div>
    </form>
  );
}
