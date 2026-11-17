# SPIKE-0002 — Subscription-backed Pi turns inside a free-plan Durable Object

**Date:** 2026-11-17 · **Code:** `spikes/codex-do/` (throwaway Worker `unicorn-spike-codex`)

## Question

Can a self-deployed, free-plan unicorn run its resident Pi loop on the user's ChatGPT subscription (Codex OAuth), with no daemon and no paid plan?

## Setup

- Front Worker authenticates and forwards; all work runs in one SQLite-backed Durable Object.
- Login uses Codex device-code flow implemented with plain `fetch` (`auth.openai.com/api/accounts/deviceauth/*`, then `/oauth/token`). Credential stored in DO storage.
- Turns reuse the production `PiResidentAgent` and `createResidentTools`, with in-memory stores and realistically sized fixtures, and pi-ai's `openai-codex-responses` stream over SSE.
- CPU and wall time come from `wrangler tail --format json`.

## Results

| Step | Outcome |
|---|---|
| Device-code start from Cloudflare egress | Works (DO CPU ≤ 2 ms) |
| Device-code poll + authorization-code exchange | Works; credential stored in DO |
| Refresh token from Cloudflare egress | Works |
| Model call to `chatgpt.com/backend-api/codex/responses` | **Blocked: 403 HTML "Unable to load site"** for Cloudflare Workers egress (`2a06:98c0:3600::/48`) |
| Same endpoint, unauthenticated, from a residential IP | `401 {"detail":"Unauthorized"}` — reachable; the block is by source IP |
| Front Worker CPU per request | 0–1 ms |
| DO CPU per failed turn (Pi setup, request build, retries) | 2–9 ms |

Unauthenticated reachability from the same DO:

| Endpoint | From Cloudflare egress |
|---|---|
| `chatgpt.com/backend-api/codex/responses` | 403 HTML block |
| `api.anthropic.com/v1/messages` | 401 JSON (reachable) |
| `api.githubcopilot.com/chat/completions` | 400 JSON (reachable) |
| `api.openai.com/v1/responses` | 429 "Slow down" |

## Conclusions

1. **ChatGPT-subscription inference cannot run inside a Worker.** OpenAI's auth endpoints accept Cloudflare egress, but the ChatGPT backend refuses it at the edge. No code change fixes a source-IP block.
2. **The CPU wall is not the constraint.** The front Worker stays near 0 ms; the DO has a 30 s per-request CPU budget on the free plan, and the non-network parts of a turn measured single-digit milliseconds. A full successful tool loop was not measured because no model call succeeded.
3. Anthropic and Copilot endpoints are reachable from Cloudflare egress; whether their subscription OAuth tokens are accepted from there is untested.

## Open options

- Run the brain where a residential IP and the subscription already live (the user's machine, as the local executor), keeping the Worker as the always-on body.
- Test Claude or Copilot subscription OAuth from the DO.
- Relay only Codex model calls through a user-run process. This reintroduces a process the user must keep running.
