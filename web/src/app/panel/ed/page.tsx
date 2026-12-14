"use client";

import { judgedSentence } from "@/components/units/JudgedTag";
import type { Judged } from "@/types";
import React, { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import * as stylex from "@stylexjs/stylex";
import { ArrowLeft, Check, ExternalLink, User } from "lucide-react";
import { PageFrame } from "@/components/Shell";
import { shortAgo } from "@/lib/date";
import { useCachedJson } from "@/lib/query-cache";
import { usePanelData } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, fonts, text } from "@/styles/tokens.stylex";

const s = stylex.create({
  post: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
  },
  postSep: {
    marginTop: 18,
    paddingTop: 18,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  by: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
    fontSize: text.body,
  },
  avatar: {
    display: "inline-grid",
    placeItems: "center",
    width: 24,
    height: 24,
    borderRadius: 999,
    flexShrink: 0,
    fontSize: text.caption,
    fontWeight: 600,
    letterSpacing: "0.02em",
    lineHeight: 1,
    userSelect: "none",
  },
  avatarAnon: {
    backgroundColor: colors.control,
    color: colors.muted,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.separator,
  },
  avatarStaff: {
    backgroundColor: colors.opalSoft,
    color: colors.opalText,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.opalSoft,
  },
  avatarStudent: {
    color: colors.fg,
    borderWidth: 1,
    borderStyle: "solid",
  },
  body: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    overflowWrap: "anywhere",
    lineHeight: 1.6,
    color: colors.fg,
  },
  textBlock: {
    whiteSpace: "pre-wrap",
    margin: 0,
  },
  codeBlock: {
    margin: 0,
    paddingTop: 10,
    paddingBottom: 10,
    paddingLeft: 12,
    paddingRight: 12,
    borderRadius: 8,
    backgroundColor: colors.control,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.separator,
    fontFamily: fonts.mono,
    fontSize: text.small,
    lineHeight: 1.5,
    overflowX: "auto",
    whiteSpace: "pre",
  },
  inlineCode: {
    fontFamily: fonts.mono,
    fontSize: text.small,
    backgroundColor: colors.control,
    borderRadius: 5,
    paddingTop: 1,
    paddingBottom: 1,
    paddingLeft: 5,
    paddingRight: 5,
  },
  replies: {
    listStyle: "none",
    marginTop: 8,
    marginBottom: 0,
    paddingLeft: 16,
    borderLeftWidth: 2,
    borderLeftStyle: "solid",
    borderLeftColor: colors.control,
    display: "flex",
    flexDirection: "column",
    gap: 12,
  },
});

interface EdPost {
  author: string;
  role: string;
  endorsed?: boolean;
  votes: number;
  at?: string;
  body: string;
  replies: EdPost[];
}

interface EdApiPayload {
  ok: boolean;
  threadId: number;
  known: { title: string; url: string | null; course: string | null } | null;
  /** The forum judge's reading of this thread, when it has one. */
  judged?: Judged | null;
  view: { title: string; url: string; category?: string; post: EdPost; answers: EdPost[]; comments: EdPost[] } | null;
  problem: string | null;
}

const AVATAR_HUES = [210, 165, 32, 265, 340, 190, 85, 18] as const;

function authorInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter((p) => !/^(?:dr|prof|mr|ms|mrs)\.?$/i.test(p));
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase();
}

function avatarHue(name: string): number {
  let hash = 2166136261;
  for (let i = 0; i < name.length; i += 1) {
    hash ^= name.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return AVATAR_HUES[(hash >>> 0) % AVATAR_HUES.length]!;
}

function AuthorAvatar({ author, role }: { author: string; role: string }) {
  const isAnon = !author.trim() || author.trim().toLowerCase() === "anonymous";
  if (isAnon) {
    return (
      <span {...stylex.props(s.avatar, s.avatarAnon)} aria-hidden="true">
        <User size={13} strokeWidth={1.8} />
      </span>
    );
  }
  const initials = authorInitials(author);
  if (role && role !== "student") {
    return (
      <span {...stylex.props(s.avatar, s.avatarStaff)} aria-hidden="true">
        {initials}
      </span>
    );
  }
  const hue = avatarHue(author);
  return (
    <span
      {...stylex.props(s.avatar, s.avatarStudent)}
      style={{
        backgroundColor: `hsla(${hue}, 52%, 48%, 0.14)`,
        borderColor: `hsla(${hue}, 46%, 48%, 0.26)`,
      }}
      aria-hidden="true"
    >
      {initials}
    </span>
  );
}

function renderEdInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRe = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*(?!\s)[^*\n]+(?<!\s)\*)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const tok = match[0];
    if (tok.startsWith("`") && tok.endsWith("`")) {
      nodes.push(
        <code key={key++} {...stylex.props(s.inlineCode)}>
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (tok.startsWith("**") && tok.endsWith("**")) {
      nodes.push(<strong key={key++}>{tok.slice(2, -2)}</strong>);
    } else if (tok.startsWith("*") && tok.endsWith("*")) {
      nodes.push(<em key={key++}>{tok.slice(1, -1)}</em>);
    }
    last = match.index + tok.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function EdBody({ text }: { text: string }) {
  const trimmed = text.trim();
  if (!trimmed) return <div {...stylex.props(s.body)}>(no text)</div>;
  const parts: Array<{ kind: "text" | "code"; content: string }> = [];
  const fenceRe = /```[^\n`]*\n([\s\S]*?)```/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = fenceRe.exec(trimmed)) !== null) {
    const before = trimmed.slice(last, match.index).replace(/^\n+|\n+$/g, "");
    if (before) parts.push({ kind: "text", content: before });
    parts.push({ kind: "code", content: match[1]!.replace(/\n$/, "") });
    last = match.index + match[0].length;
  }
  const tail = trimmed.slice(last).replace(/^\n+|\n+$/g, "");
  if (tail) parts.push({ kind: "text", content: tail });

  return (
    <div {...stylex.props(s.body)}>
      {parts.map((part, idx) =>
        part.kind === "code" ? (
          <pre key={idx} {...stylex.props(s.codeBlock)}>
            <code>{part.content}</code>
          </pre>
        ) : (
          <p key={idx} {...stylex.props(s.textBlock)}>
            {renderEdInline(part.content)}
          </p>
        ),
      )}
    </div>
  );
}

function PostView({ post, nowMs }: { post: EdPost; nowMs: number }) {
  return (
    <article {...stylex.props(s.post)}>
      <header {...stylex.props(s.by)}>
        <AuthorAvatar author={post.author} role={post.role} />
        <strong>{post.author}</strong>
        {post.role && post.role !== "student" ? <span {...stylex.props(ui.badge)}>{post.role === "admin" ? "staff" : post.role}</span> : null}
        {post.endorsed ? (
          <span {...stylex.props(ui.badge, ui.badgeOk)}>
            <Check size={11} />
            Endorsed
          </span>
        ) : null}
        {post.at ? <span {...stylex.props(ui.muted, ui.small)}>{shortAgo(post.at, nowMs)}</span> : null}
        {post.votes > 0 ? <span {...stylex.props(ui.muted, ui.small)}>{post.votes} {post.votes === 1 ? "vote" : "votes"}</span> : null}
      </header>
      <EdBody text={post.body} />
      {post.replies.length > 0 ? (
        <ol {...stylex.props(s.replies)}>
          {post.replies.map((r, i) => (
            <li key={i}>
              <PostView post={r} nowMs={nowMs} />
            </li>
          ))}
        </ol>
      ) : null}
    </article>
  );
}

function EdContent() {
  const params = useSearchParams();
  const id = params.get("id") ?? "";
  const { data } = usePanelData();
  const { data: payload, loading, error, reload } = useCachedJson<EdApiPayload>(
    id ? `/panel/api/ed/${encodeURIComponent(id)}` : null,
    { staleMs: 30_000 },
  );

  const nowMs = data ? Date.parse(data.meta.now) : Date.now();
  const title = payload?.view?.title ?? payload?.known?.title ?? "Ed thread";
  const edUrl = payload?.view?.url ?? payload?.known?.url ?? null;

  return (
    <PageFrame
      title={title}
      subtitle={`${payload?.known?.course ? `${payload.known.course} · ` : ""}${data?.meta.demo ? "Ed Discussion, demo copy." : "Ed Discussion, read live."}`}
      wide={false}
      actions={
        <>
          <Link href="/panel/changes/" {...stylex.props(ui.btn, ui.btnSecondary)}>
            <ArrowLeft size={13} />
            Back
          </Link>
          {edUrl ? (
            <a href={edUrl} target="_blank" rel="noopener noreferrer" {...stylex.props(ui.btn, ui.btnSecondary)}>
              <span>Open in Ed</span>
              <ExternalLink size={13} />
            </a>
          ) : null}
        </>
      }
    >
      {error && !payload ? (
        <section {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardBody, ui.empty)} role="alert">
            <span>{error}</span>
            <button type="button" onClick={() => void reload(true)} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
              Retry
            </button>
          </div>
        </section>
      ) : !payload ? (
        <section {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardBody, ui.empty)}>{loading ? "Loading thread…" : "No thread selected."}</div>
        </section>
      ) : payload.view ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {judgedSentence(payload.judged) ? (
            <section {...stylex.props(ui.card)} aria-label="How this thread was judged">
              <p {...stylex.props(ui.cardBody, ui.muted, ui.small)} style={{ margin: 0 }}>
                {judgedSentence(payload.judged)}
              </p>
            </section>
          ) : null}
          <section {...stylex.props(ui.card)}>
            <div {...stylex.props(ui.cardBody)}>
              <PostView post={payload.view.post} nowMs={nowMs} />
            </div>
          </section>
          {payload.view.answers.length > 0 ? (
            <section {...stylex.props(ui.card)}>
              <div {...stylex.props(ui.cardHead)}>
                <h2 {...stylex.props(ui.cardTitle)}>
                  {payload.view.answers.length} answer{payload.view.answers.length === 1 ? "" : "s"}
                </h2>
              </div>
              <div {...stylex.props(ui.cardBody)}>
                {payload.view.answers.map((a, i) => (
                  <div key={i} {...stylex.props(i > 0 && s.postSep)}>
                    <PostView post={a} nowMs={nowMs} />
                  </div>
                ))}
              </div>
            </section>
          ) : null}
          {payload.view.comments.length > 0 ? (
            <section {...stylex.props(ui.card)}>
              <div {...stylex.props(ui.cardHead)}>
                <h2 {...stylex.props(ui.cardTitle)}>
                  {payload.view.comments.length} comment{payload.view.comments.length === 1 ? "" : "s"}
                </h2>
              </div>
              <div {...stylex.props(ui.cardBody)}>
                {payload.view.comments.map((c, i) => (
                  <div key={i} {...stylex.props(i > 0 && s.postSep)}>
                    <PostView post={c} nowMs={nowMs} />
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </div>
      ) : (
        <section {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardBody, ui.dangerText)}>
            {payload.problem ?? "Thread unavailable."}
          </div>
        </section>
      )}
    </PageFrame>
  );
}

export default function EdThreadPage() {
  return (
    <Suspense fallback={null}>
      <EdContent />
    </Suspense>
  );
}
