# Fredbot Config

OpenClaw plugin `fredbot-config` that lets you choose which Gateway agents use the **Fredbot v1 system prompt**.

- One switch per Gateway agent on the **Fredbot Config** page. Every agent starts off.
- **On:** that agent's embedded turns get the Fredbot v1 system prompt through `before_prompt_build`, plus the per-turn Current Time block through `prependContext`.
- **Off:** the plugin returns nothing, so OpenClaw's stock system prompt applies.
- Switch state and memory choices are saved per agent in the plugin's state directory (`fredbot-config/switches.json`) and survive restarts.

The prompt is produced by the **Fredbot Agent Loop** (version `2026.12.22.preview6`, anchored to the OpenClaw Gateway release). Pure functions in `src/loop/` render the system prompt and per-turn time block from caller-supplied inputs; `src/prompt.ts` reads the agent workspace and turns `before_prompt_build` context into those inputs.

v1 supports the **embedded OpenClaw path only**. CLI, native Codex and ACP stay stock-only for now and are left to OpenClaw.

## Workspace files

`AGENTS.md`, `SOUL.md`, `IDENTITY.md` and workspace `USER.md` are read whole from the agent workspace. Each file has a per-file limit (default 20,000 characters; set `maxFileChars` in the plugin config to change it). A file cut at the limit gets one marker next to it: `[<name> truncated at <limit> characters. Full file on disk.]`.

Personal instructions come from `users/<profile-id>/USER.md`. The ordinary `before_prompt_build` hook does not receive the selected profile id, so v1 omits the Personal instructions block rather than guessing from `users/`.

## Workspace MEMORY.md switches

Each enabled agent has three switches for `MEMORY.md`:

- **Private chats and DMs** — default on.
- **Groups, channels and rooms** — default off.
- **Background runs** (cron, heartbeat, subagent, ACP, isolated) — default on.

The memory class is chosen from the turn's chat type and session key/trigger. Shared destinations win over triggers, and ambiguous input omits `MEMORY.md`. Choices are kept when an agent is switched off and on.

On enable, Fredbot Config records the agent's prior `agents.entries.<id>.contextInjection` value, including absence, and sets the per-agent override to `"never"` so OpenClaw's embedded bootstrap injection does not duplicate our prompt. On disable it restores the prior explicit value or removes the override. It never changes `agents.defaults.contextInjection`. If an operator changed the setting after Fredbot set it, that value is preserved.

## Placeholders available in v1

OpenClaw's ordinary `before_prompt_build` hook cannot see final admitted tools, skill indexes, MCP server instructions, plugin tool guidance, project memory or session working-directory overrides. When the host exposes finalized tool names to the authorized prompt hook, Fredbot adds a short per-turn Tooling inventory to the turn context: the admitted identifiers, or an explicit no-tools line when the host reports an empty set. Both hooks share one eligibility check: a host `executionPath` must be `embedded`, and a known harness id other than `openclaw` is excluded; a missing value stays eligible. When the host supplies the optional `promptProjection()` routes and guidance, Fredbot renders them and falls back to the names-only list when the guide is missing, malformed or covers the wrong tools. Invocation mechanics come from the current tool definitions otherwise. Hosts without `list()` get no inventory, and the current host does not distinguish embedded from CLI turns in this hook, so enabled CLI turns may also receive it. Interaction usage blocks render from the same finalized admitted ids, with companion references gated independently (portal/screen, suggest_task/dismiss_task, ask_user/async). Production renders them in the authorized turn context beside Tooling.

On the Codex harness OpenClaw may also deliver AGENTS.md and request-local personal files itself. v1 leaves non-embedded harnesses on OpenClaw's stock prompt.

## Development

```sh
npm install --include=dev
npm run build
npm run validate
npm test
```
