"use client";

import React, { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import * as stylex from "@stylexjs/stylex";
import { ArrowLeft, Check, ExternalLink } from "lucide-react";
import { PageFrame } from "@/components/Shell";
import { shortAgo } from "@/lib/date";
import { useCachedJson } from "@/lib/query-cache";
import { usePanelData } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, text } from "@/styles/tokens.stylex";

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
  body: {
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    lineHeight: 1.6,
    color: colors.fg,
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
  view: { title: string; url: string; category?: string; post: EdPost; answers: EdPost[]; comments: EdPost[] } | null;
  problem: string | null;
}

function PostView({ post, nowMs }: { post: EdPost; nowMs: number }) {
  return (
    <article {...stylex.props(s.post)}>
      <header {...stylex.props(s.by)}>
        <strong>{post.author}</strong>
        {post.role && post.role !== "student" ? <span {...stylex.props(ui.badge)}>{post.role === "admin" ? "staff" : post.role}</span> : null}
        {post.endorsed ? (
          <span {...stylex.props(ui.badge, ui.badgeOk)}>
            <Check size={11} />
            Endorsed
          </span>
        ) : null}
        {post.at ? <span {...stylex.props(ui.muted, ui.small)}>{shortAgo(post.at, nowMs)}</span> : null}
        {post.votes > 0 ? <span {...stylex.props(ui.muted, ui.small)}>{post.votes} votes</span> : null}
      </header>
      <div {...stylex.props(s.body)}>{post.body.trim() || "(no text)"}</div>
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
      subtitle={`${payload?.known?.course ? `${payload.known.course} · ` : ""}Ed Discussion, read live.`}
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
