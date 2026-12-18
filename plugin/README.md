# unicorn (Claude Code plugin)

Mounts your self-deployed [unicorn](https://github.com/TuuHub/unicorn) Worker as an MCP server
and adds one skill on studying at Monash.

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
| unicorn MCP server | `.mcp.json` | Mounts `<url>/mcp` over streamable HTTP with your token as a bearer header. It carries unicorn's own tools (`changes`, `courses`, `assignment`, `file`, `propose`) and the live Moodle, Ed and OnTrack tools for the sources you signed in to. |
| Campus skill | `skills/campus/` | Goals and background for helping with Monash units: handbook, hurdles, late rules, which site holds what, course cards, and what needs the student's yes. The server also offers the same text as the MCP prompt `campus`, for clients without this plugin. |

The playbook skills and the memory hooks of earlier versions are retired; their sources stay in `playbooks/` for hosted deployments that still serve the old door.
