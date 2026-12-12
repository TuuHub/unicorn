"use client";

import React from "react";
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

function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)]+\)|\*[^*]+\*)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = tokenRe.exec(text)) !== null) {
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
      const m = tok.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/);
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

export function MarkdownText({ markdown }: { markdown: string }) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const out: React.ReactNode[] = [];
  let listBuf: string[] = [];
  let paraBuf: string[] = [];
  let key = 0;

  const flushPara = () => {
    const joined = paraBuf.join(" ").trim();
    if (joined) {
      out.push(
        <p key={key++} {...stylex.props(s.p)}>
          {renderInline(joined)}
        </p>,
      );
    }
    paraBuf = [];
  };
  const flushList = () => {
    if (listBuf.length) {
      out.push(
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
    const hm = line.match(/^#{1,4}\s+(.+)$/);
    if (hm) {
      flushPara();
      flushList();
      out.push(
        <h3 key={key++} {...stylex.props(s.h, out.length === 0 && s.hFirst)}>
          {renderInline(hm[1])}
        </h3>,
      );
      continue;
    }
    const lm = line.match(/^[-*•]\s+(.+)$/);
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

  return <div {...stylex.props(s.prose)}>{out}</div>;
}

export function InlineMarkdown({ text }: { text: string }) {
  return <>{renderInline(text)}</>;
}
