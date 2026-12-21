# unicorn (Claude Code plugin)

Mounts your self-deployed [unicorn](https://github.com/TuuHub/unicorn) Worker as an MCP server
and adds one skill on studying at Monash. In Claude's own apps add `<url>/mcp` as a connector instead;
you sign in on your panel and there is no token to copy.

## Install

```
claude plugin marketplace add TuuHub/unicorn
claude plugin install unicorn@unicorn
```

Claude Code then asks for two values (or run `/config` later to set or change them):

- **Worker URL** — your Worker's base URL, e.g. `https://unicorn.<you>.workers.dev` (no trailing slash,
  no `/mcp`).
- **MCP token** — the `MCP_TOKEN` bearer secret your Worker was deployed with. This is stored, never
  echoed back.

Restart Claude Code (or start a new session) to pick up the new MCP server and skills.

## What's in here

| piece | file(s) | what it does |
|---|---|---|
| unicorn MCP server | `.mcp.json` | Mounts `<url>/mcp` over streamable HTTP with your token as a bearer header. Four tools: `changes` for what is new since last time, `fetch` for any page of Moodle, Ed or OnTrack by its path, `search`, and `act` for replies, uploads and drafts. |
| Campus skill | `skills/campus/` | Goals and background for helping with Monash units: the handbook, hurdles, late rules, which site holds what, and what needs the student's yes. The server also offers the same text as the MCP prompt `campus`, for clients without this plugin. |
