# Fredbot Config

OpenClaw plugin `fredbot-config` that lets you choose which Gateway agents use the **Fredbot v1 system prompt**.

- One switch per Gateway agent on the **Fredbot Config** page. Every agent starts off.
- **On:** that agent's turns get the Fredbot v1 system prompt through `before_prompt_build`, plus the per-turn Current Time block through `prependContext`.
- **Off:** the plugin returns nothing, so OpenClaw's stock system prompt applies.
- Switch state is saved per agent in the plugin's state directory (`fredbot-config/switches.json`) and survives restarts.

The prompt is produced by the **Fredbot Agent Loop** (version `2026.12.22.preview1`, anchored to the OpenClaw Gateway release). Pure functions in `src/loop/` render the system prompt and per-turn time block from caller-supplied inputs; `src/prompt.ts` reads the agent workspace and turns `before_prompt_build` context into those inputs.

## Workspace files

`AGENTS.md`, `SOUL.md`, `IDENTITY.md`, workspace `USER.md` and `MEMORY.md` are read whole from the agent workspace. Each file has a per-file limit (default 20,000 characters; set `maxFileChars` in the plugin config to change it). A file cut at the limit gets one marker next to it: `[<name> truncated at <limit> characters. Full file on disk.]`. `MEMORY.md` is included only for eligible private sessions.

Personal instructions come from `users/<profile-id>/USER.md`. The ordinary `before_prompt_build` hook does not receive the selected profile id, so v1 omits the Personal instructions block rather than guessing from `users/`. `MEMORY.md` is included only when OpenClaw marks the turn `owner-private`; unknown audiences omit it.

## Placeholders available in v1

OpenClaw's `before_prompt_build` hook cannot see final admitted tools, skill indexes, MCP server instructions, plugin tool guidance, project memory or session working-directory overrides. Those placeholder blocks are omitted for now rather than invented. Interaction usage blocks render from admitted tool ids supplied to the loop; the production hook leaves them out until OpenClaw exposes admitted tools to this hook.

On the Codex harness OpenClaw may also deliver AGENTS.md and request-local personal files itself. Verify request composition there before enabling the switch for Codex agents; the embedded Gateway runtime is the v1 test target.

## Development

```sh
npm install --include=dev
npm run build
npm run validate
npm test
```
