#!/usr/bin/env node
// Spot-check what perception stored (ADR-0067). Read-only: one SELECT through wrangler.
//
//   node scripts/perception-report.mjs                 # 20 random judged items, local D1
//   node scripts/perception-report.mjs --remote        # the deployed database
//   node scripts/perception-report.mjs --remote --n 50 --question requirement_change --answer changed
//
// Prints unit, title, question, answer, probability, model and when it was judged, plus a summary
// of answers per question. Titles are the student's own data: the output stays on this machine.
import { execFileSync } from "node:child_process";

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
};
const n = Math.max(1, Math.min(500, Number(value("n", 20)) || 20));
const question = value("question", null);
const answer = value("answer", null);
const database = value("db", "unicorn");
const quote = (text) => `'${String(text).replaceAll("'", "''")}'`;

const where = [question && `a.question = ${quote(question)}`, answer && `a.answer = ${quote(answer)}`].filter(Boolean);
const pick = `SELECT a.source, a.item_id FROM annotations a ${where.length ? `WHERE ${where.join(" AND ")}` : ""} GROUP BY a.source, a.item_id ORDER BY random() LIMIT ${n}`;
const rows = `SELECT i.course AS unit, i.title, a.question, a.answer, round(a.probability, 2) AS p, a.model, a.created_at AS judged
  FROM annotations a JOIN items i ON i.source = a.source AND i.item_id = a.item_id
  WHERE (a.source, a.item_id) IN (${pick})
  ORDER BY i.course, i.title, a.question`;
const summary = `SELECT question, answer, count(*) AS n, round(avg(probability), 2) AS mean_p, model FROM annotations GROUP BY question, answer, model ORDER BY question, n DESC`;

function query(sql) {
  const out = execFileSync("npx", ["wrangler", "d1", "execute", database, flag("remote") ? "--remote" : "--local", "--json", "--command", sql], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  return JSON.parse(out)[0]?.results ?? [];
}

console.log("Answers per question\n");
console.table(query(summary));
console.log(`\n${n} items at random${where.length ? ` where ${where.join(" and ")}` : ""}\n`);
console.table(query(rows));
