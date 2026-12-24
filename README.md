# Unicorn

**One sign-in to Moodle, Ed and OnTrack for the AI you already use.**

Your university runs on three websites, and your AI can't open any of them. Unicorn signs in to all three as you and gives them to Claude, ChatGPT or any other MCP client as one set of pages it can read, search and act on. It checks for new things every hour, tells your phone what arrived, and asks you before anything is handed in or posted.

It runs on your own free Cloudflare account, so your passwords stay with you. It has no model of its own: your agent does the thinking.

<img src=".github/assets/panel-overview.jpg" alt="The Unicorn panel: what is due in the next two weeks across Moodle, Ed and OnTrack, what changed, and this week's plan" width="100%">

## What you can ask

| Ask your agent | What happens |
| --- | --- |
| "What's due this week?" | It opens `/due`: the open work from all three sites on one page, soonest first |
| "What did I miss since Friday?" | It asks for changes since it last looked: posts, moved deadlines, new marks |
| "What does FIT2004 A2 want?" | It reads the brief and its PDF, and what staff have said about it on Ed since |
| "Hand in my lab 10." | An agent that can open your files, such as Claude Code, uploads it, and you get asked before it is sent |
| "Plan my week, and keep Sunday free." | The plan goes on your page, where your other agents and your phone see it too |

## How it works

**The three sites are one tree of pages.** Your agent starts at `/`, which lists your units. From there `/FIT2004` shows a unit on every site it uses, `/FIT2004/ed` its forum, `/FIT2004/ontrack/5.1P` one task. Every page is written as a readable document, with links to the pages under it. Pasting a Moodle or Ed link works too.

**Four tools, whatever the site.**

| Tool | What it does |
| --- | --- |
| `fetch` | Opens a page by its path or link. PDF, Word and Excel files come back as text |
| `search` | Finds pages by words |
| `changes` | Lists what arrived since last time |
| `act` | Hands in work, posts, replies, messages your tutor, sets a task's status |

**You decide what it may do as you.** For each kind of action, on each unit if you like, choose whether your agent does it at once, asks you first or can't do it. Handing in, posting and replying ask first until you change that. You can say yes in the chat, where the app can show a question, or on your panel. Everything it read or did is listed there.

<img src=".github/assets/panel-activity.jpg" alt="The Activity page: a Moodle submission waiting for approval, and a list of everything each agent read or did" width="100%">

**One page about you.** How you like to be helped, your goals, your teammates, this week's plan and your notes. Every agent you connect reads it first, and writes on it only what you told it or agreed to. You can edit it yourself, see who changed what, and take any change back.

**It can wake your agent.** When an assessment appears, or its due date or brief changes, Unicorn can start a Claude Code routine or call a webhook, once per change.

## Set up

You need a free [Cloudflare account](https://dash.cloudflare.com/sign-up) and Node 22.19 or newer.

```bash
npx @tuuhub/unicorn setup
```

It signs you in to Cloudflare in your browser and puts Unicorn on your account. A coding agent can run it for you.

When it finishes it opens your panel and says where it saved your password. Then:

1. On **Connect**, sign in to Moodle, Ed and OnTrack.
2. Add `https://<your-worker>/mcp` to Claude or ChatGPT and sign in when it asks. **Connect** has the steps, and the line to paste for Claude Code, Gemini CLI, Cursor and others.
3. Ask what's due.

To update later, run `npx @tuuhub/unicorn upgrade`. Your sign-ins, settings and connected apps stay.

Unicorn was built and tested at Monash. Other universities' Moodle may work, but nobody has tried one yet.

## In a terminal

The same pages and the same rules, for you or for an agent that has a shell but isn't connected to Unicorn.

```bash
npm install -g @tuuhub/unicorn
unicorn login https://<your-worker>
```

`unicorn` shows what is due, `unicorn FIT2004/grades` opens any page, `unicorn pull <page>` saves it with its files, and `unicorn act submit <page> report.pdf` hands in. When your rules say to ask, it opens your panel and waits for your yes. `unicorn --help` has the rest.

## Learn more

- [Set up](https://unicorn.tuuhub.com/docs/unicorn/deploy), [sign in to your sites](https://unicorn.tuuhub.com/docs/unicorn/sources) and [connect an app](https://unicorn.tuuhub.com/docs/unicorn/connect)
- [Daily use](https://unicorn.tuuhub.com/docs/unicorn/daily-use)
- [Update](https://unicorn.tuuhub.com/docs/unicorn/upgrade) and [troubleshooting](https://unicorn.tuuhub.com/docs/unicorn/troubleshooting)
- [Security](https://unicorn.tuuhub.com/docs/unicorn/security): what is stored, where, and who can read it
- [Tool reference](https://unicorn.tuuhub.com/docs/unicorn/reference/tools)

Working on Unicorn itself? Run `npm ci && npm run check`; see [AGENTS.md](AGENTS.md). In a clone, `npm run setup` and `npm run upgrade` put your own version on Cloudflare.

## The command-line tools underneath

Unicorn reads each site through one of these. Each also works alone, on your own computer, with no server.

| Project | Site |
| --- | --- |
| [moodle-cli](https://github.com/bunizao/moodle-cli) | Moodle. CLI and MCP |
| [edstem-cli](https://github.com/bunizao/edstem-cli) | Ed Discussion. CLI and MCP |
| [ontrack](https://github.com/bunizao/ontrack-cli) | OnTrack and Doubtfire. CLI |

[All docs](https://unicorn.tuuhub.com/docs)

## License

Apache License 2.0. See [LICENSE](LICENSE).
