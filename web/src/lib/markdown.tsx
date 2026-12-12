"use client";

import React, { useMemo } from "react";
import * as stylex from "@stylexjs/stylex";
import { colors, fonts, text } from "@/styles/tokens.stylex";

const s = stylex.create({
  prose: {
    fontSize: text.body,
    lineHeight: 1.65,
    color: colors.fg,
  },
  h: {
    fontSize: text.body,
    fontWeight: 600,
    marginTop: 14,
    marginBottom: 6,
    color: colors.fg,
  },
  hFirst: {
    marginTop: 0,
  },
  p: {
    marginTop: 0,
    marginBottom: 10,
  },
  ul: {
    marginTop: 0,
    marginBottom: 10,
    paddingLeft: 20,
  },
  li: {
    marginTop: 3,
    marginBottom: 3,
  },
  code: {
    fontFamily: fonts.mono,
    fontSize: text.small,
    backgroundColor: colors.control,
    borderRadius: 6,
    paddingTop: 1,
    paddingBottom: 1,
    paddingLeft: 5,
    paddingRight: 5,
  },
  link: {
    color: colors.fg,
    textDecoration: "underline",
    textDecorationColor: colors.faint,
    textUnderlineOffset: 3,
  },
});

// Hoisted module-level regexes (avoids recompiling on every paragraph/list item).
const INLINE_TOKEN_RE = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)]+\)|\*[^*]+\*)/g;
const LINK_RE = /^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/;
const HEADING_RE = /^(#{1,4})\s+(.+)$/;
const LIST_ITEM_RE = /^[-*•]\s+(.+)$/;
const CRLF_RE = /\r\n/g;

function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  INLINE_TOKEN_RE.lastIndex = 0;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = INLINE_TOKEN_RE.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const tok = match[0];
    if (tok.startsWith("**") && tok.endsWith("**")) {
      nodes.push(<strong key={key++}>{tok.slice(2, -2)}</strong>);
    } else if (tok.startsWith("`") && tok.endsWith("`")) {
      nodes.push(
        <code key={key++} {...stylex.props(s.code)}>
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (tok.startsWith("[")) {
      const m = LINK_RE.exec(tok);
      if (m) {
        nodes.push(
          <a key={key++} href={m[2]} target="_blank" rel="noopener noreferrer" {...stylex.props(s.link)}>
            {m[1]}
          </a>,
        );
      } else {
        nodes.push(tok);
      }
    } else if (tok.startsWith("*") && tok.endsWith("*")) {
      nodes.push(<em key={key++}>{tok.slice(1, -1)}</em>);
    }
    last = match.index + tok.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export const MarkdownText = React.memo(function MarkdownText({ markdown }: { markdown: string }) {
  const out = useMemo(() => {
    const lines = markdown.replace(CRLF_RE, "\n").split("\n");
    const blocks: React.ReactNode[] = [];
    let listBuf: string[] = [];
    let paraBuf: string[] = [];
    let key = 0;

    const flushPara = () => {
      const joined = paraBuf.join(" ").trim();
      if (joined) {
        blocks.push(
          <p key={key++} {...stylex.props(s.p)}>
            {renderInline(joined)}
          </p>,
        );
      }
      paraBuf = [];
    };
    const flushList = () => {
      if (listBuf.length) {
        blocks.push(
          <ul key={key++} {...stylex.props(s.ul)}>
            {listBuf.map((item, idx) => (
              <li key={idx} {...stylex.props(s.li)}>
                {renderInline(item)}
              </li>
            ))}
          </ul>,
        );
        listBuf = [];
      }
    };

    for (const raw of lines) {
      const line = raw.trim();
      if (!line) {
        flushPara();
        flushList();
        continue;
      }
      const hm = HEADING_RE.exec(line);
      if (hm) {
        flushPara();
        flushList();
        const headingProps = stylex.props(s.h, blocks.length === 0 && s.hFirst);
        const content = renderInline(hm[2]);
        blocks.push(
          hm[1].length >= 4 ? (
            <h4 key={key++} {...headingProps}>
              {content}
            </h4>
          ) : (
            <h3 key={key++} {...headingProps}>
              {content}
            </h3>
          ),
        );
        continue;
      }
      const lm = LIST_ITEM_RE.exec(line);
      if (lm) {
        flushPara();
        listBuf.push(lm[1]);
        continue;
      }
      flushList();
      paraBuf.push(line);
    }
    flushPara();
    flushList();
    return blocks;
  }, [markdown]);

  return <div {...stylex.props(s.prose)}>{out}</div>;
});

export const InlineMarkdown = React.memo(function InlineMarkdown({ text }: { text: string }) {
  const nodes = useMemo(() => renderInline(text), [text]);
  return <>{nodes}</>;
});
