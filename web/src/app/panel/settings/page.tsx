"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import * as stylex from "@stylexjs/stylex";
import { Select } from "@/components/Select";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ExternalLink,
  Plug,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { SourceDot } from "@/components/BrandMark";
import { SegmentedControl } from "@/components/SegmentedControl";
import { SettingsTabs } from "@/components/SettingsTabs";
import { Collapse } from "@/components/Collapse";
import { PageFrame } from "@/components/Shell";
import { StatusRing, type TaskStatusKind } from "@/components/StatusIcon";
import { relativeTime } from "@/lib/date";
import { fetchCachedJson, getCachedQuery, invalidateQuery } from "@/lib/query-cache";
import { usePanelActions, usePanelSelector, usePanelTheme } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, fonts, radii, text, leading } from "@/styles/tokens.stylex";
import type { AskClient, SettingsApiPayload, SettingsPluginItem, SettingsSourceItem } from "@/types";
import { ASK_APPS } from "@/lib/ask-apps";

const MOBILE = "@media (max-width: 720px)";

const s = stylex.create({
  alertBanner: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    flexWrap: "wrap",
    paddingTop: 10,
    paddingBottom: 10,
    paddingLeft: 14,
    paddingRight: 12,
    marginBottom: 16,
    borderRadius: radii.md,
    backgroundColor: colors.surface2,
    color: colors.fg2,
    fontSize: text.small,
  },
  warnIcon: {
    color: colors.warning,
    flexShrink: 0,
  },
  srcGrid: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      [MOBILE]: "minmax(0, 1fr)",
    },
    gap: 14,
    alignItems: "start",
  },
  srcCard: {
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    minWidth: 0,
  },
  srcCardPaused: {
    opacity: 0.72,
  },
  srcHead: {
    display: "flex",
    alignItems: "center",
    gap: 11,
    paddingTop: 13,
    paddingBottom: 13,
    paddingLeft: 15,
    paddingRight: 14,
  },
  srcIconBox: {
    width: 30,
    height: 30,
    borderRadius: radii.sm,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
  },
  srcTitleCol: {
    flex: 1,
    minWidth: 0,
  },
  srcName: {
    margin: 0,
    fontSize: text.body,
    fontWeight: 600,
    color: colors.fg,
    lineHeight: leading.body,
  },
  srcState: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    marginTop: 2,
    fontSize: text.caption,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  srcBody: {
    paddingTop: 0,
    paddingBottom: 14,
    paddingLeft: 15,
    paddingRight: 15,
    display: "flex",
    flexDirection: "column",
    gap: 10,
  },
  srcDesc: {
    margin: 0,
    fontSize: text.small,
    lineHeight: leading.small,
    color: colors.muted,
  },
  srcError: {
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 10,
    paddingRight: 10,
    borderRadius: radii.sm,
    backgroundColor: colors.dangerSoft,
    color: colors.dangerText,
    fontSize: text.caption,
    lineHeight: leading.caption,
  },
  srcResultOk: {
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 10,
    paddingRight: 10,
    borderRadius: radii.sm,
    backgroundColor: colors.successSoft,
    color: colors.successText,
    fontSize: text.caption,
    display: "flex",
    alignItems: "center",
    gap: 6,
  },
  srcFoot: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingTop: 9,
    paddingBottom: 9,
    paddingLeft: 14,
    paddingRight: 12,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
    backgroundColor: colors.surface2,
  },
  configToggle: {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: {
      default: colors.fg2,
      ":hover": colors.fg,
    },
    fontSize: text.caption,
    fontWeight: 500,
    cursor: "pointer",
  },
  configBox: {
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
    display: "flex",
    flexDirection: "column",
    gap: 10,
  },
  field: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
  },
  label: {
    fontSize: text.caption,
    fontWeight: 500,
    color: colors.fg2,
  },
  hint: {
    margin: 0,
    fontSize: text.caption,
    lineHeight: leading.caption,
    color: colors.muted,
  },
  rowEnd: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
  },

  // Sleek 34x20 Linear spring toggle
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
    transform: "translateX(0) scale(0.84)",
    transitionProperty: "transform, background-color",
    transitionDuration: "160ms",
    transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)",
  },
  switchThumbOn: {
    backgroundColor: colors.accentFg,
    transform: "translateX(14px) scale(1)",
  },

  // Catalog panel (+ Add source)
  catalogWrap: {
    marginBottom: 18,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
    animationName: "unicorn-pop-in",
    animationDuration: "150ms",
    animationTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)",
    animationFillMode: "both",
  },
  catalogHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 10,
    paddingBottom: 10,
    paddingLeft: 16,
    paddingRight: 12,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
    backgroundColor: colors.surface2,
  },
  catalogRow: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    paddingTop: 11,
    paddingBottom: 11,
    paddingLeft: 16,
    paddingRight: 14,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  catalogRowFirst: {
    borderTopWidth: 0,
  },

  // Linear Preferences list (clean centered max-w 760px grouped rows)
  prefsWrap: {
    maxWidth: 760,
    marginLeft: "auto",
    marginRight: "auto",
    display: "flex",
    flexDirection: "column",
    gap: 16,
  },
  prefSection: {
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  prefSecHead: {
    paddingTop: 12,
    paddingBottom: 10,
    paddingLeft: 16,
    paddingRight: 16,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
    backgroundColor: colors.surface2,
  },
  prefRow: {
    display: "flex",
    alignItems: {
      default: "center",
      [MOBILE]: "flex-start",
    },
    flexDirection: {
      default: "row",
      [MOBILE]: "column",
    },
    justifyContent: "space-between",
    gap: 14,
    paddingTop: 13,
    paddingBottom: 13,
    paddingLeft: 16,
    paddingRight: 16,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  prefRowFirst: {
    borderTopWidth: 0,
  },
  prefText: {
    minWidth: 0,
    flex: 1,
  },
  prefLabel: {
    fontSize: text.small,
    fontWeight: 500,
    color: colors.fg,
  },
  prefControl: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    flexShrink: 0,
  },
  bandRow: {
    display: "flex",
    flexWrap: "wrap",
    gap: 5,
    marginTop: 7,
  },
  manifestArea: {
    fontFamily: fonts.mono,
    fontSize: text.caption,
    minHeight: 112,
  },
  linkInline: {
    color: colors.fg,
    textDecoration: "underline",
    textUnderlineOffset: 3,
    textDecorationColor: colors.faint,
  },
  spin: {
    animationName: "spin",
    animationDuration: "800ms",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
});

function LinearSwitch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      {...stylex.props(s.switchTrack, checked && s.switchTrackOn)}
    >
      <span {...stylex.props(s.switchThumb, checked && s.switchThumbOn)} />
    </button>
  );
}

function toneToRing(tone: "ok" | "warn" | "bad" | "idle"): TaskStatusKind {
  if (tone === "bad") return "overdue";
  if (tone === "warn") return "soon";
  if (tone === "ok") return "done";
  return "upcoming";
}

function SettingsContent() {
  const params = useSearchParams();
  const { pushToast, refreshBootstrap, saveAskClient } = usePanelActions();
  const { theme, setTheme } = usePanelTheme();
  const askClient = usePanelSelector((st) => st.data?.meta.askClient ?? null);
  const initialCached = getCachedQuery<SettingsApiPayload>("/settings/api");
  const [payload, setPayload] = useState<SettingsApiPayload | null>(initialCached);
  const [loading, setLoading] = useState(() => initialCached === null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const tab: "sources" | "preferences" = params.get("tab") === "preferences" ? "preferences" : "sources";
  const [showCatalog, setShowCatalog] = useState<boolean>(() => params.get("add") === "1");
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const [moodleMethod, setMoodleMethod] = useState<"okta" | "cookie">("okta");
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [cardResults, setCardResults] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  // Preference local form state
  const [timezone, setTimezone] = useState(() => initialCached?.settings.timezone ?? "Australia/Melbourne");
  const [gradeScale, setGradeScale] = useState(() => initialCached?.settings.gradeScale ?? "au");
  const [syncEnabled, setSyncEnabled] = useState(() => initialCached?.settings.syncEnabled ?? true);
  const [retentionDays, setRetentionDays] = useState(() => String(initialCached?.settings.retentionDays ?? 180));
  const [judgeKeyInput, setJudgeKeyInput] = useState("");
  const [confirmRemoveKey, setConfirmRemoveKey] = useState(false);
  const [gmailDomains, setGmailDomains] = useState(() => initialCached?.settings.gmailDomains.join("\n") ?? "");
  const [gmailAllowlist, setGmailAllowlist] = useState(() => initialCached?.settings.gmailAllowlist.join("\n") ?? "");
  const [detectedTz, setDetectedTz] = useState<string | null>(null);

  // Custom manifest add state
  const [newManifest, setNewManifest] = useState("");
  const [manifestError, setManifestError] = useState<string | null>(null);
  const [editManifests, setEditManifests] = useState<Record<string, string>>(() => {
    const drafts: Record<string, string> = {};
    if (initialCached) for (const p of initialCached.plugins) drafts[p.id] = p.manifestJson;
    return drafts;
  });

  const prevPayloadRef = useRef<SettingsApiPayload | null>(initialCached);
  const hydrateFromPayload = useCallback((next: SettingsApiPayload, preserveDirty = false) => {
    const prev = prevPayloadRef.current;
    prevPayloadRef.current = next;
    setPayload(next);
    setLoadError(null);
    if (!preserveDirty || !prev) {
      setTimezone(next.settings.timezone);
      setGradeScale(next.settings.gradeScale);
      setSyncEnabled(next.settings.syncEnabled);
      setRetentionDays(String(next.settings.retentionDays));
      setGmailDomains(next.settings.gmailDomains.join("\n"));
      setGmailAllowlist(next.settings.gmailAllowlist.join("\n"));
      const drafts: Record<string, string> = {};
      for (const p of next.plugins) drafts[p.id] = p.manifestJson;
      setEditManifests(drafts);
      return;
    }
    // During background SWR revalidation, only update fields the user has not edited locally.
    setTimezone((cur) => (cur === prev.settings.timezone ? next.settings.timezone : cur));
    setGradeScale((cur) => (cur === prev.settings.gradeScale ? next.settings.gradeScale : cur));
    setSyncEnabled((cur) => (cur === prev.settings.syncEnabled ? next.settings.syncEnabled : cur));
    setRetentionDays((cur) => (cur === String(prev.settings.retentionDays) ? String(next.settings.retentionDays) : cur));
    setGmailDomains((cur) => (cur === prev.settings.gmailDomains.join("\n") ? next.settings.gmailDomains.join("\n") : cur));
    setGmailAllowlist((cur) => (cur === prev.settings.gmailAllowlist.join("\n") ? next.settings.gmailAllowlist.join("\n") : cur));
    setEditManifests((cur) => {
      const prevMap = new Map(prev.plugins.map((p) => [p.id, p.manifestJson]));
      const nextDrafts: Record<string, string> = {};
      for (const p of next.plugins) {
        const curVal = cur[p.id];
        const prevVal = prevMap.get(p.id);
        nextDrafts[p.id] = curVal !== undefined && curVal !== prevVal ? curVal : p.manifestJson;
      }
      return nextDrafts;
    });
  }, []);

  const loadSeqRef = useRef(0);
  const loadSettings = useCallback(
    async (force = false) => {
      const seq = ++loadSeqRef.current;
      setLoadError(null);
      const hadCache = Boolean(getCachedQuery<SettingsApiPayload>("/settings/api"));
      if (!hadCache) setLoading(true);
      try {
        const json = await fetchCachedJson<SettingsApiPayload>("/settings/api", { force, staleMs: 15_000 });
        if (seq !== loadSeqRef.current) return;
        hydrateFromPayload(json, !force && hadCache);
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        setLoadError(err instanceof Error && err.message !== "Failed to fetch" ? err.message : "Couldn't load settings. Check your connection and try again.");
      } finally {
        if (seq === loadSeqRef.current) setLoading(false);
      }
    },
    [hydrateFromPayload],
  );

  useEffect(() => {
    void loadSettings(false);
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (tz) setDetectedTz(tz);
    } catch {}
  }, [loadSettings]);

  const maintDirty = Boolean(
    payload && (syncEnabled !== payload.settings.syncEnabled || retentionDays !== String(payload.settings.retentionDays)),
  );

  useEffect(() => {
    if (!maintDirty) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [maintDirty]);

  const postAction = useCallback(
    async (
      path: string,
      fields: Record<string, string>,
      opts?: { key?: string; silentToast?: boolean },
    ): Promise<{ ok: boolean; error?: string; message?: string; cardResult?: { id: string; ok: boolean; text: string } }> => {
      if (!payload) return { ok: false, error: "Not ready." };
      if (opts?.key) setBusyKey(opts.key);
      const body = new URLSearchParams();
      body.set("csrf", payload.csrf);
      for (const [k, v] of Object.entries(fields)) body.set(k, v);
      try {
        const res = await fetch(path, {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            accept: "application/json",
            "x-unicorn-ajax": "1",
          },
          body,
        });
        const json = (await res.json().catch(() => ({ ok: res.ok }))) as {
          ok: boolean;
          error?: string;
          message?: string;
          cardResult?: { id: string; ok: boolean; text: string };
          payload?: SettingsApiPayload;
        };
        if (json.payload) {
          loadSeqRef.current += 1;
          hydrateFromPayload(json.payload);
        }
        if (json.cardResult) {
          setCardResults((cur) => ({ ...cur, [json.cardResult!.id]: { ok: json.cardResult!.ok, text: json.cardResult!.text } }));
        }
        if (json.ok) {
          invalidateQuery(path === "/settings/sync-now" ? undefined : "/settings/api");
          if (!opts?.silentToast && json.message) pushToast(json.message, { tone: "success" });
          void refreshBootstrap(true);
        } else if (json.error && !opts?.silentToast) {
          pushToast(json.error, { tone: "error" });
        }
        return json;
      } catch {
        pushToast("Couldn't reach the server.", { tone: "error" });
        return { ok: false, error: "Network error." };
      } finally {
        if (opts?.key) setBusyKey(null);
      }
    },
    [hydrateFromPayload, payload, pushToast, refreshBootstrap],
  );

  const handleSyncNow = async () => {
    setSyncing(true);
    try {
      const res = await postAction("/settings/sync-now", {}, { silentToast: true });
      if (res.ok) {
        pushToast("Sync completed.", { tone: "success" });
        await loadSettings(true);
      } else {
        pushToast(res.error ?? "Sync failed.", { tone: "error" });
      }
    } finally {
      setSyncing(false);
    }
  };

  const handleToggleSource = async (src: SettingsSourceItem, nextEnabled: boolean) => {
    // 0ms optimistic flip
    setPayload((cur) =>
      cur
        ? {
            ...cur,
            sources: cur.sources.map((x) =>
              x.id === src.id
                ? { ...x, enabled: nextEnabled, state: nextEnabled ? x.state : { tone: "idle", text: "Paused" } }
                : x,
            ),
          }
        : cur,
    );
    await postAction(`/settings/sources/${src.id}/enabled`, { enabled: nextEnabled ? "1" : "0" });
  };

  const handleTogglePlugin = async (pl: SettingsPluginItem, nextEnabled: boolean) => {
    setPayload((cur) =>
      cur
        ? {
            ...cur,
            plugins: cur.plugins.map((x) => (x.id === pl.id ? { ...x, enabled: nextEnabled } : x)),
          }
        : cur,
    );
    await postAction(`/settings/plugins/${pl.id}/enabled`, { enabled: nextEnabled ? "1" : "0" });
  };

  const handleTestSource = async (id: SettingsSourceItem["id"]) => {
    setTestingId(id);
    try {
      await postAction(`/settings/sources/${id}/test`, {}, { silentToast: true });
    } finally {
      setTestingId(null);
    }
  };

  const shownSources = useMemo(() => payload?.sources.filter((x) => x.shown) ?? [], [payload]);
  const selectedScale = useMemo(
    () => payload?.gradeScales.find((g) => g.id === gradeScale) ?? payload?.gradeScales[0],
    [gradeScale, payload],
  );

  const nowMs = payload ? Date.parse(payload.now) : Date.now();
  const lastCycleText = payload?.lastCycle.at ? `Synced ${relativeTime(payload.lastCycle.at, nowMs)}` : "Not synced yet";
  // The banner below already says when hourly sync is off; the header only reports freshness.
  const headerSub = payload?.schedulerRunning ? lastCycleText : undefined;

  return (
    <PageFrame
      title="Settings"
      subtitle={headerSub}
      wide={false}
      actions={
        <>
          <button type="button" onClick={handleSyncNow} disabled={syncing || !payload} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
            <RefreshCw size={12.5} strokeWidth={1.7} {...stylex.props(syncing && s.spin)} />
            <span>{syncing ? "Syncing…" : "Sync now"}</span>
          </button>
          {tab === "sources" && (shownSources.length > 0 || (payload?.plugins.length ?? 0) > 0) ? (
            <button
              type="button"
              data-add-source-toggle
              onClick={() => setShowCatalog((v) => !v)}
              {...stylex.props(ui.btn, ui.btnSm)}
            >
              {showCatalog ? <X size={12.5} /> : <Plus size={12.5} />}
              <span>{showCatalog ? "Close catalog" : "Add source"}</span>
            </button>
          ) : null}
        </>
      }
    >
      <SettingsTabs active={tab} />
      {loadError && !payload ? (
        <div {...stylex.props(ui.empty)} role="alert">
          <span>{loadError}</span>
          <button type="button" onClick={() => void loadSettings(true)} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
            Retry
          </button>
        </div>
      ) : loading || !payload ? (
        <div {...stylex.props(ui.empty)}>Loading sources…</div>
      ) : (
        <>
          {tab === "sources" && !payload.schedulerRunning ? (
            <div {...stylex.props(s.alertBanner)} role="status">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <AlertCircle size={15} {...stylex.props(s.warnIcon)} />
                <span>
                  <strong>Hourly sync is off.</strong> {lastCycleText}.
                </span>
              </div>
              <button
                type="button"
                disabled={busyKey === "start-sched"}
                onClick={() => postAction("/settings/start-scheduler", {}, { key: "start-sched" })}
                {...stylex.props(ui.btn, ui.btnSm)}
              >
                Start hourly sync
              </button>
            </div>
          ) : null}

          {tab === "sources" ? (
            <>
              {showCatalog || (shownSources.length === 0 && payload.plugins.length === 0) ? (
                <section {...stylex.props(s.catalogWrap)} data-source-catalog>
                    <div {...stylex.props(s.catalogHead)}>
                      <div>
                        <h2 {...stylex.props(ui.cardTitle)}>
                          {shownSources.length === 0 && payload.plugins.length === 0 ? "Connect a source" : "Add a source"}
                        </h2>
                        <p {...stylex.props(ui.cardSub)}>Choose a campus system or paste a custom JSON / RSS / MCP manifest.</p>
                      </div>
                      {shownSources.length > 0 || payload.plugins.length > 0 ? (
                        <button type="button" onClick={() => setShowCatalog(false)} aria-label="Close" {...stylex.props(ui.btn, ui.btnGhost, ui.btnIcon)}>
                          <X size={14} />
                        </button>
                      ) : null}
                    </div>

                    {payload.sources.map((src, idx) => (
                      <div key={src.id} {...stylex.props(s.catalogRow, idx === 0 && s.catalogRowFirst)}>
                        <div {...stylex.props(s.srcIconBox)}>
                          <SourceDot hue={src.hue} size={8} />
                        </div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: text.body, fontWeight: 500 }}>{src.label}</div>
                          <div {...stylex.props(ui.muted, ui.small)}>{src.description}</div>
                        </div>
                        {src.shown ? (
                          <span {...stylex.props(ui.badge, ui.badgeOk)}>
                            <Check size={11} /> Added
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={busyKey === `add-${src.id}`}
                            onClick={async () => {
                              const r = await postAction(`/settings/sources/${src.id}/add`, {}, { key: `add-${src.id}` });
                              if (r.ok) {
                                setExpandedCards((c) => ({ ...c, [src.id]: true }));
                              }
                            }}
                            {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}
                          >
                            <Plus size={12} /> Add
                          </button>
                        )}
                      </div>
                    ))}

                    {payload.canAddPlugins ? (
                      <div {...stylex.props(s.catalogRow)} style={{ flexDirection: "column", alignItems: "stretch" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                          <div>
                            <div style={{ fontSize: text.small, fontWeight: 500 }}>Custom source manifest</div>
                            <div {...stylex.props(ui.muted, ui.small)}>Add an RSS feed, HTTPS JSON endpoint, or MCP tool manifest.</div>
                          </div>
                        </div>
                        <textarea
                          aria-label="Custom source manifest JSON"
                          spellCheck={false}
                          value={newManifest}
                          onChange={(e) => {
                            setNewManifest(e.target.value);
                            setManifestError(null);
                          }}
                          placeholder='{"version":1,"id":"faculty-news","name":"Faculty news","format":"rss","url":"https://...","mapping":{...}}'
                          {...stylex.props(ui.textarea, s.manifestArea)}
                        />
                        {manifestError ? <div {...stylex.props(s.srcError)}>{manifestError}</div> : null}
                        <div {...stylex.props(s.rowEnd)}>
                          <button
                            type="button"
                            disabled={!newManifest.trim() || busyKey === "add-plugin"}
                            onClick={async () => {
                              const res = await postAction("/settings/plugins", { manifest: newManifest }, { key: "add-plugin", silentToast: true });
                              if (res.ok) {
                                setNewManifest("");
                                setManifestError(null);
                                pushToast(res.message ?? "Custom source added.", { tone: "success" });
                              } else {
                                setManifestError(res.error ?? "Invalid manifest.");
                              }
                            }}
                            {...stylex.props(ui.btn, ui.btnSm)}
                          >
                            Add manifest
                          </button>
                        </div>
                      </div>
                    ) : null}
                </section>
              ) : null}

              {shownSources.length === 0 && payload.plugins.length === 0 ? null : (
                <div {...stylex.props(s.srcGrid)} data-sources-grid>
                  {shownSources.map((src) => {
                    // Before a site is chosen there is no host to probe for Okta support.
                    const offerOkta = src.id === "moodle" && (src.usesOkta || !src.prefill.baseUrl);
                    const isOpen = expandedCards[src.id] ?? !src.configured;
                    const resBanner = cardResults[src.id];
                    const confirming = confirmRemove === src.id;
                    return (
                      <article key={src.id} id={`source-${src.id}`} {...stylex.props(s.srcCard, !src.enabled && src.configured && s.srcCardPaused)} data-source-card={src.id}>
                        <div {...stylex.props(s.srcHead)}>
                          <div {...stylex.props(s.srcIconBox)}>
                            <SourceDot hue={src.hue} size={8} />
                          </div>
                          <div {...stylex.props(s.srcTitleCol)}>
                            <h3 {...stylex.props(s.srcName)}>{src.label}</h3>
                            <div {...stylex.props(s.srcState)}>
                              <StatusRing status={toneToRing(src.state.tone)} size={12} />
                              <span {...stylex.props(ui.truncate)}>{src.state.text}</span>
                            </div>
                          </div>
                          {src.configured ? (
                            <LinearSwitch
                              checked={src.enabled}
                              label={`Sync ${src.label}`}
                              onChange={(next) => handleToggleSource(src, next)}
                            />
                          ) : null}
                        </div>

                        <div {...stylex.props(s.srcBody)}>
                          {src.errorText && !resBanner ? <div {...stylex.props(s.srcError)}>{src.errorText}</div> : null}
                          {resBanner ? (
                            <div {...stylex.props(resBanner.ok ? s.srcResultOk : s.srcError)} role={resBanner.ok ? "status" : "alert"}>
                              <StatusRing status={resBanner.ok ? "done" : "overdue"} size={13} />
                              <span>{resBanner.text}</span>
                            </div>
                          ) : null}

                          {src.id === "gmail" ? (
                            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                              <p {...stylex.props(s.srcDesc)}>
                                {!payload.googleConfigured
                                  ? payload.hosted
                                    ? "Google sign-in is not configured on this server."
                                    : "Requires PLUGIN_SECRET_GOOGLE_CLIENT_ID and its secret on this Worker."
                                  : payload.gmailConnected
                                    ? "Reads only mail matching your university domains, allowlist, or unit codes."
                                    : "Connect Gmail to read course-related mail without indexing your whole inbox."}
                              </p>
                              {payload.googleConfigured && !payload.gmailConnected ? (
                                <div {...stylex.props(s.rowEnd)}>
                                  <a href="/settings/oauth/gmail/start" {...stylex.props(ui.btn, ui.btnSm)}>
                                    Connect Gmail <ExternalLink size={12} />
                                  </a>
                                </div>
                              ) : null}
                            </div>
                          ) : (
                            <>
                              <button
                                type="button"
                                aria-expanded={isOpen}
                                onClick={() => setExpandedCards((c) => ({ ...c, [src.id]: !isOpen }))}
                                {...stylex.props(s.configToggle)}
                              >
                                <ChevronDown
                                  size={13}
                                  style={{ transform: isOpen ? "rotate(0deg)" : "rotate(-90deg)", transition: "transform 140ms" }}
                                />
                                <span>{src.configured ? "Credentials & sign-in" : "Set up connection"}</span>
                              </button>

                              <Collapse open={isOpen}>
                                <div {...stylex.props(s.configBox)}>
                                  <p {...stylex.props(s.srcDesc)}>
                                    {src.instructions}{" "}
                                    <a href={src.instructionsUrl} target="_blank" rel="noopener noreferrer" {...stylex.props(s.linkInline)}>
                                      Guide
                                    </a>
                                  </p>

                                  {offerOkta ? (
                                    // Two ways in. Show one form at a time so the page asks one question.
                                    <SegmentedControl
                                      layoutKey="moodle-method"
                                      value={moodleMethod}
                                      onChange={setMoodleMethod}
                                      ariaLabel="How to sign in to Moodle"
                                      options={[
                                        { value: "okta", label: "Sign in with Okta" },
                                        { value: "cookie", label: "Paste a session cookie" },
                                      ]}
                                    />
                                  ) : null}

                                  {offerOkta && moodleMethod === "okta" ? (
                                    <form
                                      onSubmit={async (e) => {
                                        e.preventDefault();
                                        const fd = new FormData(e.currentTarget);
                                        const fields: Record<string, string> = {};
                                        fd.forEach((v, k) => {
                                          fields[k] = String(v);
                                        });
                                        await postAction("/settings/sources/moodle/okta", fields, { key: "okta-moodle" });
                                      }}
                                      style={{ display: "flex", flexDirection: "column", gap: 8 }}
                                    >
                                      {!src.configured ? (
                                        <div {...stylex.props(s.field)}>
                                          <label htmlFor="moodle-okta-url" {...stylex.props(s.label)}>Moodle address</label>
                                          <input id="moodle-okta-url" name="baseUrl" type="url" defaultValue={src.prefill.baseUrl ?? ""} placeholder="https://moodle.example.edu" spellCheck={false} autoCapitalize="off" {...stylex.props(ui.input)} />
                                        </div>
                                      ) : (
                                        <input type="hidden" name="baseUrl" value={src.prefill.baseUrl ?? ""} />
                                      )}
                                      <div {...stylex.props(s.field)}>
                                        <label htmlFor="moodle-okta-user" {...stylex.props(s.label)}>Okta username</label>
                                        <input id="moodle-okta-user" name="oktaUsername" autoComplete="username" spellCheck={false} autoCapitalize="off" placeholder={src.okta?.state === "off" ? "you@student.example.edu" : "Saved — type to replace"} {...stylex.props(ui.input)} />
                                      </div>
                                      <div {...stylex.props(s.field)}>
                                        <label htmlFor="moodle-okta-pass" {...stylex.props(s.label)}>Okta password</label>
                                        <input id="moodle-okta-pass" name="oktaPassword" type="password" autoComplete="current-password" placeholder={src.okta?.state === "off" ? "" : "Saved — type to replace"} {...stylex.props(ui.input)} />
                                      </div>
                                      <div {...stylex.props(s.field)}>
                                        <label htmlFor="moodle-okta-totp" {...stylex.props(s.label)}>Authenticator setup key (TOTP)</label>
                                        <input id="moodle-okta-totp" name="oktaTotpSecret" type="password" autoComplete="off" spellCheck={false} placeholder="Base32 setup key" {...stylex.props(ui.input)} />
                                      </div>
                                      <div {...stylex.props(s.rowEnd)}>
                                        <button type="submit" disabled={busyKey === "okta-moodle"} {...stylex.props(ui.btn, ui.btnSm)}>
                                          {busyKey === "okta-moodle" ? "Signing in…" : "Save & sign in with Okta"}
                                        </button>
                                      </div>
                                    </form>
                                  ) : null}

                                  {offerOkta && moodleMethod === "okta" ? null : (
                                  <form
                                    onSubmit={async (e) => {
                                      e.preventDefault();
                                      const fd = new FormData(e.currentTarget);
                                      const fields: Record<string, string> = {};
                                      fd.forEach((v, k) => {
                                        fields[k] = String(v);
                                      });
                                      await postAction(`/settings/sources/${src.id}`, fields, { key: `save-${src.id}` });
                                    }}
                                    style={{ display: "flex", flexDirection: "column", gap: 8 }}
                                  >
                                    {src.fields.map((field) => {
                                      const fieldId = `src-${src.id}-${field.key}`;
                                      return (
                                        <div key={field.key} {...stylex.props(s.field)}>
                                          <label htmlFor={fieldId} {...stylex.props(s.label)}>{field.label}</label>
                                          <input
                                            id={fieldId}
                                            name={field.key}
                                            type={field.type === "password" ? "password" : "text"}
                                            defaultValue={field.type === "password" ? "" : src.prefill[field.key] ?? ""}
                                            placeholder={
                                              field.type === "password"
                                                ? src.configured
                                                  ? "Saved — paste to replace"
                                                  : "Paste credential"
                                                : field.placeholder ?? ""
                                            }
                                            autoComplete="off"
                                            spellCheck={false}
                                            autoCapitalize="off"
                                            {...stylex.props(ui.input)}
                                          />
                                        </div>
                                      );
                                    })}
                                    <div {...stylex.props(s.rowEnd)}>
                                      <button type="submit" disabled={busyKey === `save-${src.id}`} {...stylex.props(ui.btn, src.configured ? ui.btnSecondary : undefined, ui.btnSm)}>
                                        {busyKey === `save-${src.id}` ? "Saving…" : src.configured ? "Save changes" : "Connect"}
                                      </button>
                                    </div>
                                  </form>
                                  )}
                                </div>
                              </Collapse>
                            </>
                          )}
                        </div>

                        <div {...stylex.props(s.srcFoot)}>
                          {src.configured && src.id !== "gmail" ? (
                            <button
                              type="button"
                              disabled={testingId === src.id}
                              onClick={() => handleTestSource(src.id)}
                              {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}
                            >
                              {testingId === src.id ? "Testing…" : "Test connection"}
                            </button>
                          ) : src.id === "gmail" && payload.gmailConnected ? (
                            <a href="/settings/oauth/gmail/start" {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
                              Reconnect
                            </a>
                          ) : (
                            <span />
                          )}

                          {src.stored || !src.configured || src.id === "gmail" ? (
                            confirming ? (
                              <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                                <button
                                  type="button"
                                  onClick={() => setConfirmRemove(null)}
                                  {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={busyKey === `rm-${src.id}`}
                                  onClick={async () => {
                                    await postAction(`/settings/sources/${src.id}/disconnect`, {}, { key: `rm-${src.id}` });
                                    setConfirmRemove(null);
                                  }}
                                  {...stylex.props(ui.btn, ui.btnDanger, ui.btnSm)}
                                >
                                  Confirm remove
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmRemove(src.id)}
                                {...stylex.props(ui.btn, ui.btnDanger, ui.btnSm)}
                              >
                                <Trash2 size={12} /> Remove
                              </button>
                            )
                          ) : (
                            <span {...stylex.props(ui.muted, ui.small)}>Managed via Worker secret</span>
                          )}
                        </div>
                      </article>
                    );
                  })}

                  {payload.plugins.map((pl) => {
                    const isOpen = expandedCards[`pl-${pl.id}`] ?? false;
                    const confirming = confirmRemove === `pl-${pl.id}`;
                    return (
                      <article key={pl.id} {...stylex.props(s.srcCard, !pl.enabled && s.srcCardPaused)}>
                        <div {...stylex.props(s.srcHead)}>
                          <div {...stylex.props(s.srcIconBox)}>
                            <Plug size={14} style={{ opacity: 0.65 }} />
                          </div>
                          <div {...stylex.props(s.srcTitleCol)}>
                            <h3 {...stylex.props(s.srcName)}>{pl.name}</h3>
                            <div {...stylex.props(s.srcState)}>
                              <StatusRing status={toneToRing(pl.state.tone)} size={12} />
                              <span {...stylex.props(ui.truncate)}>{pl.state.text}</span>
                            </div>
                          </div>
                          <LinearSwitch
                            checked={pl.enabled}
                            label={`Sync ${pl.name}`}
                            onChange={(next) => handleTogglePlugin(pl, next)}
                          />
                        </div>
                        <div {...stylex.props(s.srcBody)}>
                          <p {...stylex.props(s.srcDesc)}>{pl.summary}</p>
                          {pl.lastError ? <div {...stylex.props(s.srcError)}>{pl.lastError}</div> : null}
                          <button
                            type="button"
                            aria-expanded={isOpen}
                            onClick={() => setExpandedCards((c) => ({ ...c, [`pl-${pl.id}`]: !isOpen }))}
                            {...stylex.props(s.configToggle)}
                          >
                            <ChevronDown size={13} style={{ transform: isOpen ? "rotate(0deg)" : "rotate(-90deg)", transition: "transform 140ms" }} />
                            <span>Edit manifest</span>
                          </button>
                          <Collapse open={isOpen}>
                            <div {...stylex.props(s.configBox)}>
                              <textarea
                                aria-label={`Manifest JSON for ${pl.name}`}
                                spellCheck={false}
                                value={editManifests[pl.id] ?? pl.manifestJson}
                                onChange={(e) => setEditManifests((c) => ({ ...c, [pl.id]: e.target.value }))}
                                {...stylex.props(ui.textarea, s.manifestArea)}
                              />
                              <div {...stylex.props(s.rowEnd)}>
                                <button
                                  type="button"
                                  disabled={busyKey === `save-pl-${pl.id}`}
                                  onClick={() =>
                                    postAction(`/settings/plugins/${pl.id}`, { manifest: editManifests[pl.id] ?? pl.manifestJson }, { key: `save-pl-${pl.id}` })
                                  }
                                  {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}
                                >
                                  Save manifest
                                </button>
                              </div>
                            </div>
                          </Collapse>
                        </div>
                        <div {...stylex.props(s.srcFoot)}>
                          <span {...stylex.props(ui.muted, ui.small, ui.mono)}>{pl.id}</span>
                          {confirming ? (
                            <div style={{ display: "inline-flex", gap: 4 }}>
                              <button type="button" onClick={() => setConfirmRemove(null)} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  await postAction(`/settings/plugins/${pl.id}/remove`, {});
                                  setConfirmRemove(null);
                                }}
                                {...stylex.props(ui.btn, ui.btnDanger, ui.btnSm)}
                              >
                                Confirm remove
                              </button>
                            </div>
                          ) : (
                            <button type="button" onClick={() => setConfirmRemove(`pl-${pl.id}`)} {...stylex.props(ui.btn, ui.btnDanger, ui.btnSm)}>
                              <Trash2 size={12} /> Remove
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            /* Linear-style Preferences Tab */
            <div {...stylex.props(s.prefsWrap)} data-settings-prefs>
              <section {...stylex.props(s.prefSection)}>
                <div {...stylex.props(s.prefSecHead)}>
                  <h2 {...stylex.props(ui.cardTitle)}>Appearance</h2>
                </div>
                <div {...stylex.props(s.prefRow, s.prefRowFirst)}>
                  <div {...stylex.props(s.prefText)}>
                    <div {...stylex.props(s.prefLabel)}>Theme</div>
                    <p {...stylex.props(s.hint)}>Saved in this browser.</p>
                  </div>
                  <div {...stylex.props(s.prefControl)}>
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
                  </div>
                </div>
              </section>

              <section {...stylex.props(s.prefSection)}>
                <div {...stylex.props(s.prefSecHead)}>
                  <h2 {...stylex.props(ui.cardTitle)}>Regional & Grading</h2>
                </div>

                <div {...stylex.props(s.prefRow, s.prefRowFirst)}>
                  <div {...stylex.props(s.prefText)}>
                    <div {...stylex.props(s.prefLabel)}>Timezone</div>
                    <p {...stylex.props(s.hint)}>
                      Daily digest arrives at 07:00 in this timezone.
                      {detectedTz && detectedTz !== timezone ? (
                        <>
                          {" "}
                          Browser is in {detectedTz}.{" "}
                          <button type="button" onClick={() => setTimezone(detectedTz)} {...stylex.props(s.linkInline)} style={{ border: 0, background: "none", padding: 0, cursor: "pointer" }}>
                            Use it
                          </button>
                        </>
                      ) : null}
                    </p>
                  </div>
                  <div {...stylex.props(s.prefControl)}>
                    <Select
                      variant="inline"
                      ariaLabel="Timezone"
                      value={timezone}
                      onChange={setTimezone}
                      options={[...new Set([...payload.commonTimezones, timezone, ...(detectedTz ? [detectedTz] : [])])].map((tz) => ({ value: tz, label: tz }))}
                    />
                    <button
                      type="button"
                      disabled={busyKey === "tz"}
                      onClick={() => postAction("/settings/timezone", { timezone }, { key: "tz" })}
                      {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}
                    >
                      Save
                    </button>
                  </div>
                </div>

                <div {...stylex.props(s.prefRow)}>
                  <div {...stylex.props(s.prefText)}>
                    <div {...stylex.props(s.prefLabel)}>Grade scale</div>
                    <p {...stylex.props(s.hint)}>How Grades labels marks next to their percentage.</p>
                    {selectedScale && selectedScale.bands.length > 0 ? (
                      <div {...stylex.props(s.bandRow)}>
                        {selectedScale.bands.map((b) => (
                          <span
                            key={b.label}
                            {...stylex.props(
                              ui.badge,
                              b.tier <= 2 ? ui.badgeOk : b.tier === 4 ? ui.badgeWarn : b.tier === 5 ? ui.badgeDanger : undefined,
                            )}
                          >
                            {b.label}
                            {b.min ? ` ${b.min}+` : ""}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  <div {...stylex.props(s.prefControl)}>
                    <Select
                      variant="inline"
                      ariaLabel="Grade scale"
                      value={gradeScale}
                      onChange={setGradeScale}
                      options={payload.gradeScales.map((g) => ({ value: g.id, label: g.name }))}
                    />
                    <button
                      type="button"
                      disabled={busyKey === "scale"}
                      onClick={() => postAction("/settings/grade-scale", { gradeScale }, { key: "scale" })}
                      {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}
                    >
                      Save
                    </button>
                  </div>
                </div>

                <div {...stylex.props(s.prefRow)}>
                  <div {...stylex.props(s.prefText)}>
                    <div {...stylex.props(s.prefLabel)}>Open prompts in</div>
                    <p {...stylex.props(s.hint)}>Where Catch me up, Plan my week and the other prompts in the panel open with one click. The menu beside each still offers the others and Copy.</p>
                  </div>
                  <div {...stylex.props(s.prefControl)}>
                    <Select
                      variant="inline"
                      ariaLabel="Open prompts in"
                      value={askClient ?? ""}
                      onChange={(v) => void saveAskClient((v || null) as AskClient | null)}
                      options={[{ value: "", label: "Ask each time" }, ...ASK_APPS.map((app) => ({ value: app.id as string, label: app.label }))]}
                    />
                  </div>
                </div>
              </section>

              <section {...stylex.props(s.prefSection)}>
                <div {...stylex.props(s.prefSecHead)}>
                  <h2 {...stylex.props(ui.cardTitle)}>Sync & Storage</h2>
                </div>

                <div {...stylex.props(s.prefRow, s.prefRowFirst)}>
                  <div {...stylex.props(s.prefText)}>
                    <div {...stylex.props(s.prefLabel)}>Pull sources every hour</div>
                    <p {...stylex.props(s.hint)}>Turning this off pauses automatic pulls while keeping all synced items.</p>
                  </div>
                  <LinearSwitch checked={syncEnabled} onChange={setSyncEnabled} label="Pull sources every hour" />
                </div>

                <div {...stylex.props(s.prefRow)}>
                  <div {...stylex.props(s.prefText)}>
                    <div {...stylex.props(s.prefLabel)}>Retention window</div>
                    <p {...stylex.props(s.hint)}>Older non-unit items move to the archive after this many days (7–3650).</p>
                  </div>
                  <div {...stylex.props(s.prefControl)}>
                    <input
                      type="number"
                      min={7}
                      max={3650}
                      value={retentionDays}
                      onChange={(e) => setRetentionDays(e.target.value)}
                      aria-label="Retention days"
                      {...stylex.props(ui.input, ui.tabular)}
                      style={{ width: 84, height: 30 }}
                    />
                    <span {...stylex.props(ui.muted, ui.small)}>days</span>
                    <button
                      type="button"
                      disabled={busyKey === "maint" || !maintDirty}
                      onClick={() =>
                        postAction(
                          "/settings",
                          { retentionDays, ...(syncEnabled ? { syncEnabled: "on" } : {}) },
                          { key: "maint" },
                        )
                      }
                      {...stylex.props(ui.btn, !maintDirty && ui.btnSecondary, ui.btnSm)}
                    >
                      {busyKey === "maint" ? "Saving…" : maintDirty ? "Save changes" : "Saved"}
                    </button>
                  </div>
                </div>
              </section>

              {payload.judgeKey ? (
                <section {...stylex.props(s.prefSection)} aria-labelledby="judge-key-title">
                  <div {...stylex.props(s.prefSecHead)}>
                    <h2 id="judge-key-title" {...stylex.props(ui.cardTitle)}>Forum reading</h2>
                  </div>
                  <div {...stylex.props(s.prefRow, s.prefRowFirst)}>
                    <div {...stylex.props(s.prefText)}>
                      <div {...stylex.props(s.prefLabel)}>Gemini key</div>
                      <p {...stylex.props(s.hint)}>
                        With a key, unicorn sends the text of new forum posts and staff replies to Google&apos;s Gemini, which judges what each post is about and whether staff changed what you must do. Use a key from a paid Google AI account: Google may use text sent with a free key to improve its products. Your agent can see whether a key is set, never the key.
                      </p>
                    </div>
                    <div {...stylex.props(s.prefControl)}>
                      {payload.judgeKey.set ? (
                        <>
                          <span {...stylex.props(ui.muted, ui.small)}>
                            {payload.judgeKey.from === "env" ? "Set on the server" : "Saved"}, ending {payload.judgeKey.last4}
                          </span>
                          <button
                            type="button"
                            disabled={busyKey === "judge-test"}
                            onClick={() => void postAction("/settings/judge-key", { action: "test" }, { key: "judge-test" })}
                            {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}
                          >
                            {busyKey === "judge-test" ? "Testing…" : "Test"}
                          </button>
                          {payload.judgeKey.from === "panel" ? (
                            <button
                              type="button"
                              disabled={busyKey === "judge-remove"}
                              onClick={() => {
                                if (!confirmRemoveKey) return setConfirmRemoveKey(true);
                                setConfirmRemoveKey(false);
                                void postAction("/settings/judge-key", { action: "remove" }, { key: "judge-remove" });
                              }}
                              onBlur={() => setConfirmRemoveKey(false)}
                              {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}
                            >
                              {confirmRemoveKey ? "Click again to remove" : "Remove"}
                            </button>
                          ) : null}
                        </>
                      ) : (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            void postAction("/settings/judge-key", { action: "save", key: judgeKeyInput }, { key: "judge-save" }).then((r) => {
                              if (r.ok) setJudgeKeyInput("");
                            });
                          }}
                          style={{ display: "flex", gap: 8, alignItems: "center" }}
                        >
                          <input
                            type="password"
                            autoComplete="off"
                            spellCheck={false}
                            value={judgeKeyInput}
                            onChange={(e) => setJudgeKeyInput(e.target.value)}
                            placeholder="Paste a Gemini API key"
                            aria-label="Gemini API key"
                            {...stylex.props(ui.input)}
                            style={{ width: 220, height: 30 }}
                          />
                          <button type="submit" disabled={busyKey === "judge-save" || judgeKeyInput.trim().length < 20} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
                            {busyKey === "judge-save" ? "Checking…" : "Save"}
                          </button>
                        </form>
                      )}
                    </div>
                  </div>
                </section>
              ) : null}

              {shownSources.some((x) => x.id === "gmail") ? (
                <section {...stylex.props(s.prefSection)}>
                  <div {...stylex.props(s.prefSecHead)}>
                    <h2 {...stylex.props(ui.cardTitle)}>Gmail Scope</h2>
                  </div>
                  <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
                    <div {...stylex.props(s.field)}>
                      <label htmlFor="gmail-domains-input" {...stylex.props(s.label)}>University domains (one per line)</label>
                      <textarea id="gmail-domains-input" spellCheck={false} value={gmailDomains} onChange={(e) => setGmailDomains(e.target.value)} placeholder="monash.edu" {...stylex.props(ui.textarea)} />
                    </div>
                    <div {...stylex.props(s.field)}>
                      <label htmlFor="gmail-allowlist-input" {...stylex.props(s.label)}>Allowed senders (one per line)</label>
                      <textarea id="gmail-allowlist-input" spellCheck={false} value={gmailAllowlist} onChange={(e) => setGmailAllowlist(e.target.value)} placeholder="convenor@monash.edu" {...stylex.props(ui.textarea)} />
                    </div>
                    <div {...stylex.props(s.rowEnd)}>
                      <button
                        type="button"
                        disabled={busyKey === "gmail-scope"}
                        onClick={() => postAction("/settings/gmail-scope", { gmailDomains, gmailAllowlist }, { key: "gmail-scope" })}
                        {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}
                      >
                        Save Gmail scope
                      </button>
                    </div>
                  </div>
                </section>
              ) : null}

              {payload.grants.length > 0 ? (
                <section {...stylex.props(s.prefSection)}>
                  <div {...stylex.props(s.prefSecHead)}>
                    <h2 {...stylex.props(ui.cardTitle)}>Connected OAuth Apps</h2>
                  </div>
                  {payload.grants.map((g, idx) => (
                    <div key={g.id} {...stylex.props(s.prefRow, idx === 0 && s.prefRowFirst)}>
                      <div {...stylex.props(s.prefText)}>
                        <div {...stylex.props(s.prefLabel)}>{g.clientName ?? g.clientId}</div>
                        <p {...stylex.props(s.hint)}>{g.scope.join(", ") || "mcp"}</p>
                      </div>
                      <form method="post" action="/settings/oauth/apps/revoke" style={{ margin: 0 }}>
                        <input type="hidden" name="csrf" value={payload.csrf} />
                        <input type="hidden" name="grantId" value={g.id} />
                        <button type="submit" {...stylex.props(ui.btn, ui.btnDanger, ui.btnSm)}>
                          Revoke
                        </button>
                      </form>
                    </div>
                  ))}
                </section>
              ) : null}
            </div>
          )}
        </>
      )}
    </PageFrame>
  );
}

export default function SettingsPage() {
  return (
    <Suspense fallback={null}>
      <SettingsContent />
    </Suspense>
  );
}
