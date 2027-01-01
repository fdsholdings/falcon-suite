# Fredbot Work

Keep talking to your agent. In a supported private chat, Work reviews the exchange after the reply. If the agent omitted a material limitation, it can come back with evidence, consequences and uncertainty. It can also offer a specific idea when there is a useful opportunity. Nothing starts on your behalf.

Open Work for recent updates across agents, decisions, corrections and optional ideas. Open a source chat to continue or dismiss an idea. There is no setup form or task hierarchy. The agent gets a bounded recap in another verified private conversation with the same person. Treat summaries as leads. Check source messages and current instructions before acting.

## Scope and cost

- Requires an embedded owner-private webchat with verified authorship and host conversation access. Background review uses one tool-free model fork per eligible completed turn, with a 45-second timeout. Model charges may apply. Set the plugin configuration field `review` to false to disable background review. Local restriction and delivery capture remain active.
- The host must support completed-turn anchors, session generations and private transcript notices. A posted notice is visible in the source conversation. External notifications, read receipts and post-restart review retries are outside this version. Check important deliveries directly.
- Work uses a local rolling working set, separate from the configured memory provider. Only recent entries (30 days) appear. Suggestions expire after one day. The only agent tool, `fredbot_work_read`, reads same-person, same-agent context. OpenClaw controls session execution.
- Breaking change: old Work tools, schedules that called them, and old project views have no automatic replacement. Retire or migrate those dependencies before installation. The old database stays untouched. Restore the previous plugin and matching snapshot for access.

See the [review contract](../../docs/work-spec.md) and [upgrade guide](../../docs/suite-rebrand.md).
