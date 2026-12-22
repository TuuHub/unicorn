// Builds every unicorn fixture into .wrangler/compare/fixtures/<variant>.sqlite. Run with
// `npm run eval:compare:fixtures`. The first run in the cloud (GEMINI_API_KEY set) fills the
// perception cache, evals/compare/judgments.json; commit it, and later builds need no key.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { generateWorld } from "./semester";
import { buildUnicornFixture, CachedJudge, VARIANTS } from "./unicorn-world";

const root = process.cwd();
const out = path.resolve(process.env.COMPARE_FIXTURES ?? ".wrangler/compare/fixtures");
mkdirSync(out, { recursive: true });
const judge = new CachedJudge(path.join(root, "evals/compare/judgments.json"));
const world = generateWorld();
const only = (process.env.COMPARE_VARIANTS ?? "").split(",").filter(Boolean);
try {
  for (const variant of Object.values(VARIANTS)) {
    if (only.length && !only.includes(variant.id)) continue;
    const started = Date.now();
    const report = await buildUnicornFixture(variant, path.join(out, `${variant.id}.sqlite`), judge, world);
    console.log(JSON.stringify({ ...report, seconds: Math.round((Date.now() - started) / 1000), judgeMisses: judge.misses }));
  }
} finally {
  judge.save();
}
