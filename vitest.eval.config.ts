import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config";

// Evals live outside the unit suite (`npm test` never picks them up): `npm run eval` runs the
// deterministic door checks, `npm run eval:agent` drives a real model against the door.
export default mergeConfig(
  base,
  defineConfig({
    test: {
      include: ["evals/**/*.eval.ts"],
      testTimeout: 600_000,
      hookTimeout: 120_000,
    },
  }),
);
