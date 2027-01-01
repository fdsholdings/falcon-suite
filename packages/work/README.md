# Fredbot Work · review preview

Talk normally in a private web chat. Work looks for a specific way to help. A draft is never permission to make a change.

- **Missing caveat.** If a tool reports that an export is a static snapshot and the final answer leaves that out, a reviewer can return once to the original conversation to explain the limitation.
- **An option.** A recurring problem can suggest a timer or other improvement. Dismiss an idea without starting anything.
- **A quiet goal.** After a day, an open outcome gets one opportunity for a tool-free draft or analysis, even without a new message. A later deferral puts the outcome on hold. This is not a deadline scheduler.
- **Across conversations.** The signed-in user sees recent outcomes, pending decisions and suggestions across their agents. Each agent receives only its own recent context with that user. The configured provider owns durable memory; OpenClaw owns execution.

## Before enabling

New installation only. No former settings, records, policy mappings or aliases. Requires a compatible OpenClaw host (SDK 2026.12.22), embedded owner-private webchat with authenticated attribution and conversation read permission, a selected decision provider and an allowed model. Enable the custom plugin UI to use the overview.

Set `plugins.entries.fredbot-work.config.mode` deliberately:

- **off** (default): no collection, calls, notices or injected context.
- **shadow**: sends eligible exchanges to the configured decision model. Preview shows proposed reviews; no agent fork, chat notice or prompt addition.
- **active**: also permits a model fork with no tools. It can produce a draft, stay silent or flag that the user needs a private transcript notice. No external sends or phone receipt claims.

Both enabled modes may cost money. They send the current request, a short history, final response, bounded tool evidence and relevant prior outcome excerpts to the decision provider. A fork also sees its source conversation. Use only with providers approved for that content. Local observations are read for 30 days, suggestions for one day. Expired records are pruned while enabled; disabling leaves stored data in place.

## What to check

The routing questions live in [decision.ts](src/decision.ts). A strong yes (≥0.85) or no (≤0.15) is required for each part of a wake. Uncertainty suppresses the wake. Thresholds are provisional. The plugin can compare up to eight recent items and revisit due outcomes on a minute timer. Later input invalidates a pending draft. The source session generation must still match. A refused review or failed post is not proof of delivery.

This is a review build. Offline stand-ins found too many false alarms and missed ideas. Before any rollout, use an approved provider and held-back conversations to measure unnecessary wakes, missed help, actual receipt, useful progress and total cost. Do not enable active review on a production installation on the strength of fixture results.
