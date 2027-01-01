# Fredbot Config

Use **Fredbot Config** to set standing behavior for one Gateway agent. Use **Fredbot Work** for durable goals and suggestions, and OpenClaw for execution in this conversation. Changing instructions or tracking work never grants approval.

## Edit an agent

1. Choose **Edit behavior**. Start with **Chief of Staff** for coordination across owners, **Teammate** for a bounded assignment, or **No role preset** for custom instructions only. Selecting a preset keeps your other fields.
2. Describe responsibilities, scope, communication preferences, standing rules and actions requiring approval. Each field allows 1,200 characters. Instructions apply across the agent’s eligible conversations, including groups and background runs. Do not put personal information or secrets here. These are instructions, not access controls.
3. **Preview changes** shows the exact added behavior block from the prompt renderer. The file report models a private chat with no project, not every turn. Workspace text, private profiles, session details and provider records are never returned by the preview. **Cancel** discards the draft. No settings change until **Save changes**.
4. **Use role defaults** clears the custom fields in the draft. **Restore previous** loads the last saved version before the current one, including its role. Preview and save to apply either change. A changed draft, stale revision, changed switches, changed connection or service restart requires a new preview.

The prompt and workspace memory switches still save immediately. Every agent starts off. Saving behavior while off leaves it inactive. **On** uses the Fredbot v1 prompt on the next eligible turn. **Off** returns no override. Enablement, memory choices and the current and previous behavior are stored in the plugin state directory, not in agent files. There is no behavior-editing agent tool.

## Check the effect

Use **Refresh status** in the editor after a turn. Saved revisions are persistent. Rendered means the prompt hook returned a prompt. Applied means the matching run’s model-input hook showed the saved behavior (or its removal), not that the model obeyed it. Observations reset on service restart. Missing run IDs, unavailable model-input hooks or superseding turns can leave application unconfirmed. A failed build returns no prompt override. Check host prompt permissions and other plugins if the model input differs.

Both prompt hooks exclude explicit non-embedded paths (including CLI and ACP) and harnesses other than OpenClaw (including native Codex). Missing host path or harness values stay eligible for compatibility; older hosts may not distinguish CLI turns. Config returns prompt and additive turn context, leaving Work and other plugins’ separate context to the host. The authorized hook adds only the finalized admitted tool inventory, interaction guidance and the active memory prompt section available through the synchronous SDK. Without a tool list it returns nothing. Config cannot reproduce host-only asynchronous prompt preparations.

The configured workspace supplies `AGENTS.md`, `SOUL.md`, `IDENTITY.md`, workspace `USER.md` and eligible `MEMORY.md`. Project-scoped entries require matching active project keys. Config never guesses a personal profile or reads `users/<profile-id>/USER.md`. **Last rendered files** reports actual inclusion and truncation. Missing, empty or unreadable files are unavailable. Each file has a separate `maxFileChars` limit (default 20,000); truncation adds a local marker. Project memory shares the remaining memory file budget.

## Memory and host ownership

Workspace `MEMORY.md` defaults to on for private chats and background runs, off for groups, channels and rooms. Shared destinations override background triggers. Unclassified turns omit memory. These switches do not select a provider or control provider recall.

The selected provider owns learning and recall. When supported, Config requests status using the operator’s existing scope, reports the provider and check time, and closes the status handle. No search, test save or private diagnostic payload is needed. Degraded and unavailable reports are shown as such. A ready provider is **incomplete** evidence: this SDK does not attest to both learning and recall. Missing or mismatched signals are **unknown**, not healthy.

On enable Config records the agent’s prior `contextInjection` setting (including inheritance), then sets its override to `never` to avoid duplicate bootstrap injection. Disable restores that setting only if the override remains in place. Config does not change agent defaults. Editing behavior does not touch host settings or workspace files.

## Upgrade and recovery

Keep a protected backup of `fredbot-config/switches.json` before upgrading. Legacy v1 switches and v2 settings are read in place; behavior is optional in v2. Unreadable or incompatible state stays off and blocks saves. Restore a compatible backup with the service stopped before retrying. Older writers may discard behavior fields, so back up the current file before downgrading. For ordinary behavior changes use **Restore previous**, not a file rollback.

## Development

With the repository dependencies installed, run `npm run build`, `npm run validate` and `npm test` in this package. The editor replay uses the built UI, feature handlers, temporary settings and prompt hooks. It tests deterministic behavior, not live provider access, model quality or delivery.
