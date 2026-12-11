# AGENTS.md

Guidance for coding agents working in this repository.

## Internal notes

Decision records (ADR-NNNN), architecture, glossary, the panel design system, release steps and the design skills (`panel-design` and others) live in the private repo TuuHub/unicorn-internal, not here. When you have access it is checked out next to this one, at `../unicorn-internal`:

- `../unicorn-internal/docs/ADR.md`: read the ADR a code comment cites before changing that code; record a new decision there.
- `../unicorn-internal/docs/ARCHITECTURE.md`, `INTERACTION.md`, `GLOSSARY.md`: keep them true when a change here makes them wrong.
- `../unicorn-internal/docs/DESIGN.md` and `../unicorn-internal/.agents/skills/panel-design/SKILL.md`: read before changing any panel page.
- `../unicorn-internal/docs/RELEASING.md`: versions and releases.

Never copy those files back into this repo: it is public. Public user docs live in bunizao/cli-kit-docs (published at unicorn.tuuhub.com/docs).

## Commands

```bash
npm ci
npm run check   # tsc --noEmit + vitest
```
