# Unicorn

**A memory system for the agents you study with.**

Unicorn reads Ed, Moodle, Canvas, Gmail and feeds every hour and remembers what each said. It also keeps what your agents learn about you: one fact per entry, shared by Claude, ChatGPT, Gemini and any other MCP client. Every new chat, on any device, starts from the same memory.

It runs as a remote MCP server on your own free Cloudflare account. It has no model of its own: your agent does the thinking.

## Try the demo

**[try-unicorn.tuuhub.com](https://try-unicorn.tuuhub.com)**

No sign-up. Each visitor gets a private copy of a made-up semester for 24 hours: five units, about seventy deadlines, released marks, a thousand forum threads and a memory your agents have been keeping for ten weeks. Change anything you like. Connect Claude or ChatGPT to it from the Connect page and ask it what is due.

<a href="https://try-unicorn.tuuhub.com"><img src=".github/assets/demo-overview.jpg" alt="The Unicorn panel on the demo semester: deadlines for the next week and what changed in the forums" width="100%"></a>

## Memory

Most agent memory is a Markdown file the model rewrites. Unicorn keeps each fact as its own entry instead, and checks it against the campus data it already holds.

<a href="https://try-unicorn.tuuhub.com/panel/memory/"><img src=".github/assets/demo-memory.jpg" alt="The Memory page: suggestions to keep or turn down, memory grouped by topic and unit, and who changed what" width="100%"></a>

**One fact, one entry.** Each entry has a stable id (`m_3f2a91c0`), its text, and optionally a unit, an expiry date and the synced item it rests on. Entries sit in four stores: your profile, your rules, this term's units (Unicorn builds that one itself) and notes for everything else.

**A small write contract.** Agents change memory with five operations: `add`, `patch`, `remove`, `confirm` and `merge`, over four fields: `content`, `course`, `expires` and `evidence`. Nothing else. The write path rejects instructions copied from forum posts or emails, secrets, and other people's private details.

**You decide what matters, not the agent.** Agents don't rate how important a fact is. You pin the ones that must always be in context. Everything else is ranked by `0.72 × relevance + 0.14 × recency + 0.14 × use`, where use counts how often agents actually found the entry. A pin counts as fully used.

**No duplicates across languages.** Tell one agent something in Chinese and another in English, and Unicorn still notices it is the same fact. After every add it returns the similar entries, in any script, with a ready `merge` that keeps one entry with the newest wording. Search works the same way: English words and Chinese bigrams, no embeddings, and the agent can pass several phrasings at once.

**Facts that know when they may be wrong.** An entry like "A2 is due Friday" links to the synced assignment. When Moodle moves the deadline, the entry is flagged *may be stale* in every session until an agent or you checks it.

**Nothing is lost.** Every edit keeps the earlier version. The panel shows who changed what and why, and undo puts it back. An agent cannot write an undone line again for 30 days.

**Bring what another AI already knows.** On a fresh install, paste one prompt into ChatGPT, Claude or Gemini and paste its answer back, or let a connected agent send it with `import_memory`. Unicorn parses the reply, blocks secrets and ID numbers, flags guesses and near-duplicates, and nothing becomes memory until you keep it.

**Dreams.** Pick how much your agent may do on its own: off, light, standard or deep, each with a weekly token budget. Overnight it tidies memory, catches up on what changed, plans the week, and once a week zooms out: where each unit stands, which weeks are heavy, and patterns in how you work. Patterns arrive as suggestions on the Memory page; you keep them or turn them down.

[How memory works](https://unicorn.tuuhub.com/docs/unicorn/memory)

## What you can ask

| Ask your agent | What Unicorn gives it |
| --- | --- |
| "What changed since Tuesday?" | Every new post, deadline move and grade, in order |
| "What is due in the next week?" | Deadlines across every unit and system |
| "Show me everything for FIT2004." | One unit joined across Ed, Moodle and Canvas, with what memory holds about it |
| "Plan my week." | The `weekly-plan` playbook, with a plan both laptop and phone see |
| "How am I going this term?" | The `zoom-out` playbook |
| "Remember that tutorials are optional." | A rule kept word for word |

In Claude and ChatGPT, answers can come back as cards instead of text. Unicorn never writes to your sources.

## Set up

Three ways in, the same code underneath:

- **Use a hosted instance**: sign up, paste your Ed and Canvas tokens, then paste the instance's `/mcp` address into Claude or ChatGPT and sign in in the pop-up. No terminal.
- **Host it for your friends or class**: run the Node server on your own machine with Docker. See [docs/HOSTED.md](docs/HOSTED.md).
- **Self-deploy on your free Cloudflare account**, so nobody else holds your tokens.

To self-deploy, ask your coding agent (Claude Code, Codex, or anything with a terminal) from a clone of this repository:

```text
Read https://unicorn.tuuhub.com/docs/unicorn/agent-setup.md and set up unicorn for me.
```

Or by hand, from a clone (`npm run setup`) or from npm with no clone:

```bash
npm install -g @tuuhub/unicorn
unicorn setup
```

Setup deploys the Worker to your Cloudflare account, then walks you through each source. Then [connect a client](https://unicorn.tuuhub.com/docs/unicorn/connect): add the Worker's `/mcp` address as a custom connector in Claude or ChatGPT, or as a remote MCP server in Claude Code.

## The `unicorn` CLI

The same npm package installs `unicorn`, one command for Moodle, Ed Discussion and OnTrack. It signs in on your machine and calls each site directly, and reuses what moodle-cli, edstem-cli and ontrack already saved.

```bash
unicorn auth moodle --url https://moodle.example.edu
unicorn                    # your units and what is due in the next two weeks
unicorn due --days 7
unicorn FIT2004            # one unit across Moodle, Ed and OnTrack
unicorn changes --since 2026-12-01   # from your Worker
```

Every Moodle, Ed and OnTrack action is also there under `unicorn moodle|ed|ontrack`. Anything that writes asks first and takes `--dry-run`. [CLI docs](https://unicorn.tuuhub.com/docs/unicorn/cli)

## Learn more

- [Deploy](https://unicorn.tuuhub.com/docs/unicorn/deploy) and [add sources](https://unicorn.tuuhub.com/docs/unicorn/sources)
- [Connect a client](https://unicorn.tuuhub.com/docs/unicorn/connect)
- [Memory](https://unicorn.tuuhub.com/docs/unicorn/memory)
- [Daily use](https://unicorn.tuuhub.com/docs/unicorn/daily-use)
- [Playbooks](https://unicorn.tuuhub.com/docs/unicorn/playbooks) and [widgets](https://unicorn.tuuhub.com/docs/unicorn/widgets)
- [Your own tools](https://unicorn.tuuhub.com/docs/unicorn/custom-tools)
- [Upgrade](https://unicorn.tuuhub.com/docs/unicorn/upgrade)
- [Security](https://unicorn.tuuhub.com/docs/unicorn/security)
- [Troubleshooting](https://unicorn.tuuhub.com/docs/unicorn/troubleshooting)
- [Tool reference](https://unicorn.tuuhub.com/docs/unicorn/reference/tools)

Working on Unicorn itself? Run `npm ci && npm run check`; see [AGENTS.md](AGENTS.md).

## Part of Unicorn

Live tools answer what is there now; Unicorn answers what changed.

| Project | Layer | What it does |
| --- | --- | --- |
| **[Unicorn](https://github.com/TuuHub/unicorn)** (you are here) | **Memory** | **Remembers your campus sources and what your agents learn about you. Remote MCP.** |
| [moodle-cli](https://github.com/bunizao/moodle-cli) | Live | Moodle. CLI, local and remote MCP. |
| [edstem-cli](https://github.com/bunizao/edstem-cli) | Live | Ed Discussion. CLI, local and remote MCP. |
| [ontrack](https://github.com/bunizao/ontrack-cli) | Live | OnTrack and Doubtfire. CLI only. |

[All docs](https://unicorn.tuuhub.com/docs) · [CLIs overview](https://unicorn.tuuhub.com/cli) · [Connect an MCP client](https://unicorn.tuuhub.com/docs/mcp)

## License

Apache License 2.0. See [LICENSE](LICENSE).
