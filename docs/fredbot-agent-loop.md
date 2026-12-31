# Fredbot Agent Loop

Versioned component in Fredbot Config. The Agent Loop owns every instruction and context block that Fredbot Config produces for one agent turn. Each piece that OpenClaw lets us replace gets exactly one pure function. The loop composes those outputs into the request that goes to the model.

Status: v0.1 design, 2026-12-29. Template lives in the Fredbot Config decision doc (Doc Hub).

## Why a loop component

OpenClaw builds the request. Fredbot Config cannot change every part of it, and it should not patch OpenClaw to try. The Agent Loop is the one place where our prompt, context and usage text are generated, versioned and tested. Swap the version number to change what every agent of that config receives.

## What the loop produces

For a turn, the Agent Loop returns named outputs. Each output maps to one part of the request.

| Output                                                                        | What it fills                              | Can we replace it?                | Function                    |
| ----------------------------------------------------------------------------- | ------------------------------------------ | --------------------------------- | --------------------------- |
| `systemPrompt`                                                                | System message in `messages`               | Yes, via `before_prompt_build`    | `buildSystemPrompt(input)`  |
| `appendContext`                                                               | Text placed after the user message         | Yes, per-turn hook                | `buildAppendContext(input)` |
| `tools`                                                                       | Top-level `tools` array                    | Yes, via tool policy/registration | `buildTools(input)`         |
| `toolGuidance`                                                                | Per-tool guidance inside the system prompt | Yes                               | `buildToolGuidance(input)`  |
| Turn Environment                                                              | Messaging, output directives, UI blocks    | No; OpenClaw generates            | read-only input             |
| Conversation Behavior, Temporal Context, active subagent/media/account blocks | Per-turn user-role context                 | No; OpenClaw generates            | read-only input             |
| Post-render blocks                                                            | Workspace permissions, model identity      | No; OpenClaw appends              | read-only input             |

Verified for Marin: OpenAI-compatible `openai-completions`, so `systemPrompt` is the first system message in `messages` and tools are the top-level `tools` array. One copy, no duplication.

## Functions

All functions are pure: input in, text or data out. No network, no clock reads, no file reads inside them; the caller passes time, files and tool state.

### `buildSystemPrompt(input) → string`

Renders the full Fredbot Config system prompt from the template and the Placeholder Rendering Spec. `input` carries: workspace file contents, workspace facts, admitted tools, tool guidance, skills, MCP instructions, interaction tool set, runtime facts. OpenClaw's generated runtime blocks are never passed through here; they arrive outside the system prompt.

Sections in fixed order: standing instructions, Persona, Workspace preferences, Personal instructions, Memory, Context Interpretation, Workspace, Your body, Tooling, Tool Use, Tool and Account Care, Interaction, Runtime facts.

### `buildAppendContext(input) → string`

Renders the per-turn block appended after the user message. Composes the Current time line, Tooling inventory, and Interaction section in that order from whatever inputs are available: the ordinary hook supplies the time, and the authorized hook supplies tooling and Interaction.

### `buildCurrentTimeLine(input) → string`

Renders the Current time line. Inserts `LOCAL_DATETIME`, `TIME_ZONE`, `DAY_OF_WEEK` from the caller-supplied clock and profile. It is one section of `buildAppendContext`; nothing here enters `buildSystemPrompt`, so the cached system prefix stays intact.

### `buildTools(input) → ToolDefinition[]`

Returns the tool array for the turn from admitted tools and policies. This is the only place tool set changes; `buildSystemPrompt` reads the same admitted set to decide which Interaction blocks render.

### `buildToolGuidance(input) → string`

Returns plugin-supplied tool guidance plus the fixed mechanics blocks that belong inside Tool Use. Kept separate so it can be cached and tested by itself.

### `drawInteractionBlock(toolId, input) → string | null`

Renders our own Interaction usage block into the system prompt when the tool is admitted. These sentences are ours; they are not OpenClaw Turn Environment blocks. Not a request part of its own.

### `buildInteraction(input) → string`

Concatenates the admitted Interaction usage blocks for the system prompt. Internal to `buildSystemPrompt`.

### `buildTurnSnapshot(input) → LoopOutput` (internal aggregator, not an OpenClaw part)

Calls the builders above and returns `{ systemPrompt, appendContext, tools, toolGuidance, version }`. This is our own convenience wrapper; it has no OpenClaw hook. Only the per-part functions map to request parts.

### `renderWorkspaceFile(file, limit) → string`

Returns a workspace file whole, or cut at the per-file limit with the per-file marker `[filename truncated at <limit> characters. Full file on disk.]`. One marker per cut file.

## Read-only inputs the loop must account for

The loop does not generate these; it must name them in Context Interpretation and Your body so the agent recognizes them on arrival.

- Turn Environment: Messaging, Assistant Output Directives, Collapsible Details, Control UI Embed, Control UI Side Chat.
- Temporal Context and the per-turn time block.
- Conversation info, Conversation Behavior, active subagents, media tasks, account inventories, skill review notices, System prompt update.
- Post-render Workspace permissions and model-identity line.

## Versioning

- Component name: **Fredbot Agent Loop**.
- Version is anchored to the OpenClaw Gateway release it is built on.
- Preview format: `<gateway-version>.preview<N>`, starting at `.preview1`; each preview increment bumps `N`. Current target: `2026.12.24.preview2`.
- Release format: `<gateway-version>.<N>`, starting at `.1`; the extra digit increments if multiple stable Loop versions ship on the same OpenClaw release.
- Any change to template wording, placeholder conditions or ordering bumps the Loop version.
- The version string ships in the loop output and in Config's agent preview so a rendered prompt can be traced to the loop version that made it.
- Renderer tests: snapshot the full system prompt for a fixture agent, assert no literal `{{`, assert stable prefix bytes across two turns that differ only in time.

## Open items

- Confirm whether the model-identity line is appended or de-duplicated when Runtime facts already contains it.
- Decide the package location (`packages/config` or inside the plugin) and the concrete TypeScript types.
- First prototype: wire `buildSystemPrompt` + `buildCurrentTimeLine` behind the hook on a test agent and inspect a real Marin request.
