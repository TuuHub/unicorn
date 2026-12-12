"use client";

import React, { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import * as stylex from "@stylexjs/stylex";
import { Search } from "lucide-react";
import { PageFrame } from "@/components/Shell";
import { internalHref } from "@/lib/date";
import { ui } from "@/styles/primitives";
import { colors, radii, text } from "@/styles/tokens.stylex";

const s = stylex.create({
  bar: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    paddingTop: 3,
    paddingBottom: 3,
    paddingLeft: 12,
    paddingRight: 6,
    borderRadius: radii.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    marginBottom: 18,
  },
  input: {
    flex: 1,
    minWidth: 0,
    height: 36,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.fg,
    fontSize: text.title,
    outline: "none",
  },
  row: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    paddingTop: 11,
    paddingBottom: 11,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  rowFirst: {
    borderTopWidth: 0,
    paddingTop: 2,
  },
});

interface SearchHit {
  title: string;
  course: string | null;
  source: string;
  href: string | null;
  external?: boolean;
  due?: string;
}

function SearchContent() {
  const params = useSearchParams();
  const urlQ = params.get("q") ?? "";
  const [query, setQuery] = useState(urlQ);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [count, setCount] = useState(0);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sync input when navigating to /panel/search/?q=... from CommandPalette or links.
  useEffect(() => {
    setQuery(urlQ);
  }, [urlQ]);

  useEffect(() => {
    const q = query.trim();
    if (typeof window !== "undefined") {
      const nextUrl = q ? `/panel/search/?q=${encodeURIComponent(q)}` : "/panel/search/";
      if (`${window.location.pathname}${window.location.search}` !== nextUrl) {
        window.history.replaceState(null, "", nextUrl);
      }
    }
    if (!q) {
      setHits([]);
      setCount(0);
      setError(null);
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    setSearching(true);
    const timer = setTimeout(() => {
      fetch(`/panel/api/search?q=${encodeURIComponent(q)}&limit=30`, {
        credentials: "same-origin",
        signal: controller.signal,
      })
        .then((r) => r.json())
        .then((json: { ok?: boolean; count?: number; items?: SearchHit[]; error?: string }) => {
          if (controller.signal.aborted) return;
          if (!json.ok) {
            setError(json.error ?? "Search couldn't run.");
            setHits([]);
            setCount(0);
          } else {
            setError(null);
            setHits(json.items ?? []);
            setCount(json.count ?? (json.items?.length ?? 0));
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) setError("Search failed.");
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, 140);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  return (
    <PageFrame title="Search" wide={false}>
      <div {...stylex.props(s.bar)}>
        <Search size={16} style={{ opacity: 0.55 }} />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search posts, assignments, announcements, emails…"
          aria-label="Search everything"
          autoFocus
          {...stylex.props(s.input)}
        />
      </div>

      {!query.trim() ? (
        <p {...stylex.props(ui.muted, ui.small)}>
          Matches titles and bodies across every source. Add a unit code (e.g. <code>FIT2004 exam</code>) to narrow it down.
        </p>
      ) : error ? (
        <section {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardBody, ui.dangerText)}>
            {error}
          </div>
        </section>
      ) : (
        <section {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardHeadRow)}>
            <h2 {...stylex.props(ui.cardTitle, ui.tabular)} aria-live="polite">
              {searching ? "Searching…" : `${count} result${count === 1 ? "" : "s"}`}
            </h2>
          </div>
          <div {...stylex.props(ui.cardBody)}>
            {hits.length === 0 && !searching ? (
              <div {...stylex.props(ui.empty)}>No matches.</div>
            ) : (
              hits.map((hit, idx) => {
                const href = internalHref(hit.href);
                return (
                  <div key={`${hit.source}-${hit.title}-${idx}`} {...stylex.props(s.row, idx === 0 && s.rowFirst)}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      {hit.course ? <span {...stylex.props(ui.badge, ui.badgeCourse)}>{hit.course}</span> : null}
                      {href && hit.external ? (
                        <a href={href} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 500 }}>
                          {hit.title}
                        </a>
                      ) : href ? (
                        <Link href={href} style={{ fontWeight: 500 }}>
                          {hit.title}
                        </Link>
                      ) : (
                        <span style={{ fontWeight: 500 }}>{hit.title}</span>
                      )}
                    </div>
                    <div {...stylex.props(ui.muted, ui.small)}>
                      {hit.source}
                      {hit.due ? ` · due ${hit.due}` : ""}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      )}
    </PageFrame>
  );
}

export default function SearchPage() {
  return (
    <Suspense fallback={null}>
      <SearchContent />
    </Suspense>
  );
}
