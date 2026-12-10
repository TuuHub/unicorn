<p align="center"><a href="https://unicorn.tuuhub.com"><img src=".github/assets/hero.jpg" alt="unicorn: the memory layer for the AI agent you already use" width="100%"></a></p>

# 🦄 unicorn

**Give your AI agent a memory of your campus.**

unicorn reads Ed, Moodle, Canvas, Gmail and feeds every hour, and remembers what each said. Your agent can then ask what changed, see one course across every system, and keep a shared plan.

It is a remote MCP server on your own free Cloudflare account. It has no model of its own: your agent does the thinking.

[![Apache-2.0 License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

> 🦄 The memory layer of unicorn. Live tools answer what is there now; unicorn answers what changed.
>
> 📖 **[Read the docs](https://unicorn.tuuhub.com/docs/unicorn)**

## Set up

Three ways in, the same code underneath:

- **Use a hosted instance**: sign up, paste your Ed and Canvas tokens, then paste the instance's `/mcp` address into Claude or ChatGPT and sign in in the pop-up. No terminal.
- **Host it for your friends or class**: run the Node server on your own machine with Docker. See [docs/HOSTED.md](docs/HOSTED.md).
- **Self-deploy on your free Cloudflare account**, so nobody else holds your tokens:

```bash
npm install -g @tuuhub/unicorn
unicorn setup
```

Setup deploys the Worker from the installed package to your Cloudflare account (no clone needed), then walks you through each source. Or ask your coding agent:

```text
Read https://unicorn.tuuhub.com/docs/unicorn/agent-setup.md and set up unicorn for me.
```

## Use it from

| Where | How |
| --- | --- |
| Claude, ChatGPT or any web AI | Add your Worker as a custom connector. [Connect](https://unicorn.tuuhub.com/docs/unicorn/connect) |
| Claude Code, Cowork | Add the same Worker as a remote MCP server. [Connect](https://unicorn.tuuhub.com/docs/unicorn/connect) |

## The `unicorn` CLI

The same package installs `unicorn`, one command for Moodle, Ed Discussion and OnTrack, and for the Worker itself. It signs in on your machine and calls each site directly; nothing goes through the Worker. It reuses what moodle-cli, edstem-cli and ontrack already saved, so if you use them you start signed in.

```bash
unicorn auth login         # pick Moodle, Ed, OnTrack or your Worker; it asks for the rest

unicorn                    # what is due in the next two weeks, and your units
unicorn FIT2094            # one unit across its Moodle course, Ed course and OnTrack project
unicorn due --days 7
unicorn find "week 5" FIT2094
unicorn read FIT2094#42    # an Ed thread, an OnTrack task or a Moodle activity

unicorn submit FIT1045 1.1P report.pdf       # shows what will be sent, then asks
unicorn download FIT1045 1.1P --to ~/Units   # the task sheet and its resources
unicorn reply FIT2094#42 -m "Thanks, that fixed it."
unicorn ask FIT2094 "Is the exam closed book?"

unicorn status             # sign-ins on this machine, and your Worker's sync
unicorn sync               # make the Worker fetch every source now
unicorn memory add "FIT2094 exam is closed book" --unit FIT2094
unicorn settings set timezone Australia/Melbourne
unicorn sources disable gmail
```

You name the unit; unicorn finds which source holds the thing. When two sources have it, it lists both and does nothing until you say which. Every Operation of each source is also there under its own name: `unicorn moodle --help`, `unicorn ed --help`, `unicorn ontrack --help`.

Anything that writes shows its plan and asks first. `--dry-run` prints the plan and stops, `--yes` skips the question, and from a pipe a write without `--yes` changes nothing. Downloads never replace a file without `--force`. Output is a table on a terminal and JSON in a pipe. `unicorn skills generate` prints a SKILL.md for coding agents and `unicorn commands` the full command tree.

## What you can ask

| Ask your agent | What unicorn gives it |
| --- | --- |
| “What changed since Tuesday?” | Every new post, deadline move and grade, in order |
| “What is due in the next week?” | Deadlines across every course and system |
| “Show me everything for UNIT.” | One course joined across Ed, Moodle and Canvas |
| “Plan my week.” | The `weekly-plan` playbook, with a plan both laptop and phone see |
| “Brief me on the forum.” | The `forum-brief` playbook |

In Claude and ChatGPT, answers can come back as cards instead of text. unicorn never writes to your sources.

Your agent also keeps a small memory in unicorn: who you are, what you are following up, and this term's units, which unicorn detects itself. Every new chat, on any device, starts by reading it. The dashboard (`/panel`) shows that memory, lets you edit it, and logs every call your agents made and every sync unicorn ran.

## Learn more

- [Deploy](https://unicorn.tuuhub.com/docs/unicorn/deploy) and [add sources](https://unicorn.tuuhub.com/docs/unicorn/sources)
- [Connect a client](https://unicorn.tuuhub.com/docs/unicorn/connect)
- [Daily use](https://unicorn.tuuhub.com/docs/unicorn/daily-use)
- [Playbooks](https://unicorn.tuuhub.com/docs/unicorn/playbooks) and [widgets](https://unicorn.tuuhub.com/docs/unicorn/widgets)
- [Your own tools](https://unicorn.tuuhub.com/docs/unicorn/custom-tools)
- [Upgrade](https://unicorn.tuuhub.com/docs/unicorn/upgrade)
- [Security](https://unicorn.tuuhub.com/docs/unicorn/security)
- [Troubleshooting](https://unicorn.tuuhub.com/docs/unicorn/troubleshooting)
- [Tool reference](https://unicorn.tuuhub.com/docs/unicorn/reference/tools)

Working on unicorn itself? The design notes and decision records are in [docs/](docs/).

## 🦄 Part of unicorn

Live tools answer what is there now; unicorn answers what changed.

| Project | Layer | What it does |
| --- | --- | --- |
| **[🦄 unicorn](https://github.com/TuuHub/unicorn)** (you are here) | **Memory** | **Remembers your campus sources and tells your agent what changed. Remote MCP.** |
| [moodle-cli](https://github.com/bunizao/moodle-cli) | Live | Moodle. CLI, local and remote MCP. |
| [edstem-cli](https://github.com/bunizao/edstem-cli) | Live | Ed Discussion. CLI, local and remote MCP. |
| [ontrack](https://github.com/bunizao/ontrack-cli) | Live | OnTrack and Doubtfire. CLI only. |

📖 [All docs](https://unicorn.tuuhub.com/docs) · [CLIs overview](https://unicorn.tuuhub.com/cli) · [Connect an MCP client](https://unicorn.tuuhub.com/docs/mcp)

## License

Apache License 2.0. See [LICENSE](LICENSE).
