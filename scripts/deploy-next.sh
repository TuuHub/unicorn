#!/usr/bin/env bash
# Deploys this checkout as a second Worker, unicorn-next, with its own D1 and KV, so a version can
# be tried without touching the main deployment. Run from the repo root with wrangler logged in.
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

sed -E "
  s/\"name\": \"unicorn\"/\"name\": \"unicorn-next\"/
  s/\"database_name\": \"unicorn\"/\"database_name\": \"unicorn-next\"/
  s/\"database_id\": \"[^\"]*\"/\"database_id\": \"$d1_id\"/
  s/\"binding\": \"OAUTH_KV\"/\"binding\": \"OAUTH_KV\", \"id\": \"$kv_id\"/
" wrangler.jsonc > "$CONFIG"
# A trial Worker can have run a version whose object classes never reached the main one. Cloudflare
# keeps that history and refuses a deployment that doesn't name it, so it is kept here, on the
# computer that did it: `{ "tag": ... }` entries, separated by commas.
if [ -f "$HOME/.unicorn-next-migrations" ]; then
  node -e '
    const fs = require("fs"), [file, extra] = process.argv.slice(1);
    const text = fs.readFileSync(file, "utf8"), start = text.indexOf("\"migrations\": ["), end = text.indexOf("\n  ]", start);
    if (start < 0 || end < 0) throw new Error("no migrations in wrangler.jsonc");
    fs.writeFileSync(file, `${text.slice(0, end)},\n    ${fs.readFileSync(extra, "utf8").trim()}${text.slice(end)}`);
  ' "$CONFIG" "$HOME/.unicorn-next-migrations"
fi
# Never the main Worker, whatever wrangler.jsonc turns into.
grep -q '"name": "unicorn-next"' "$CONFIG" && grep -q "$d1_id" "$CONFIG" && grep -q "$kv_id" "$CONFIG" || { echo "wrangler.jsonc has changed shape; fix the edits above." >&2; exit 1; }

npm run web:build
npx wrangler d1 migrations apply unicorn-next --remote -c "$CONFIG"

# First deploy only: the two secrets. ADMIN_TOKEN is the panel password; MCP_TOKEN the bearer.
# A list that fails for any reason but a missing Worker stops here: a new ADMIN_TOKEN would lock the
# saved sign-ins, which are encrypted with it.
if ! secrets=$(npx wrangler secret list -c "$CONFIG" 2>&1); then
  echo "$secrets" | grep -qE "10007|does not exist" || { echo "Could not read the Worker's secrets: $secrets" >&2; exit 1; }
  secrets="[]"
fi
for name in ADMIN_TOKEN MCP_TOKEN; do
  if ! echo "$secrets" | grep -q "\"$name\""; then
    value=$(node -e 'console.log(require("crypto").randomBytes(24).toString("base64url"))')
    echo "$value" | npx wrangler secret put "$name" -c "$CONFIG" >/dev/null 2>&1 || true
    echo "$name=$value" >> "$HOME/.unicorn-next-secrets"; chmod 600 "$HOME/.unicorn-next-secrets"; echo "Saved $name to ~/.unicorn-next-secrets"
  fi
done

url=$(npx wrangler deploy -c "$CONFIG" | tee /dev/stderr | grep -oE 'https://unicorn-next\.[a-z0-9.-]+\.workers\.dev' | tail -1)
rm -f "$CONFIG"

# The hourly sync, which nothing else starts. A new version can take some seconds to answer everywhere. The password goes over stdin: arguments are public on this computer.
password=$(sed -n 's/^ADMIN_TOKEN=//p' "$HOME/.unicorn-next-secrets" | tail -1)
printf 'Authorization: Bearer %s' "$password" | curl -fsS --retry 8 --retry-delay 3 --retry-all-errors -X POST "$url/schedule" -H @- >/dev/null && echo "Hourly sync is on."
