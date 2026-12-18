#!/usr/bin/env bash
# Deploys the campus pass as a second Worker, unicorn-next, with its own D1 and KV, so it can be
# tried without touching the main deployment. Run from the repo root with wrangler logged in.
# Safe to run again: it reuses the database and namespace it finds.
set -euo pipefail

CONFIG=wrangler.next.local.jsonc

d1_id=$(npx wrangler d1 list --json | node -e 'const l=JSON.parse(require("fs").readFileSync(0,"utf8"));const d=l.find(x=>x.name==="unicorn-next");if(d)console.log(d.uuid)')
if [ -z "$d1_id" ]; then
  npx wrangler d1 create unicorn-next >/dev/null
  d1_id=$(npx wrangler d1 list --json | node -e 'const l=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(l.find(x=>x.name==="unicorn-next").uuid)')
fi

kv_id=$(npx wrangler kv namespace list | node -e 'const l=JSON.parse(require("fs").readFileSync(0,"utf8"));const n=l.find(x=>x.title==="unicorn-next-oauth");if(n)console.log(n.id)')
if [ -z "$kv_id" ]; then
  npx wrangler kv namespace create unicorn-next-oauth >/dev/null
  kv_id=$(npx wrangler kv namespace list | node -e 'const l=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(l.find(x=>x.title==="unicorn-next-oauth").id)')
fi

sed "s/REPLACE_WITH_D1_ID/$d1_id/; s/REPLACE_WITH_KV_ID/$kv_id/" wrangler.next.jsonc > "$CONFIG"

npm run web:build
npx wrangler d1 migrations apply unicorn-next --remote -c "$CONFIG"

# First deploy only: the two secrets. ADMIN_TOKEN is the panel password; MCP_TOKEN the bearer.
secrets=$(npx wrangler secret list -c "$CONFIG" 2>/dev/null || echo "[]")
for name in ADMIN_TOKEN MCP_TOKEN; do
  if ! echo "$secrets" | grep -q "\"$name\""; then
    value=$(node -e 'console.log(require("crypto").randomBytes(24).toString("base64url"))')
    echo "$value" | npx wrangler secret put "$name" -c "$CONFIG" >/dev/null 2>&1 || true
    echo "$name=$value" >> "$HOME/.unicorn-next-secrets"; chmod 600 "$HOME/.unicorn-next-secrets"; echo "Saved $name to ~/.unicorn-next-secrets"
  fi
done

npx wrangler deploy -c "$CONFIG"
rm -f "$CONFIG"
