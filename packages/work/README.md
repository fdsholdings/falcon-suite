# Fredbot Work

Open Work to see what needs a decision, what’s happening across projects and agents,
and what you could do next. The overview covers recorded work. It can miss conversations;
recent activity shows up to 30 entries. Search or open a project for more context.

- **Needs you** brings together questions, alternatives, decisions and delivery checks.
  Work that needs a decision stays visible in its project.
- **What’s happening** shows projects, jobs and standalone tasks alongside tracked outcomes.
  Choose **New goal** or say “Track a goal: prepare a preview for review only.”
  Link a project on creation or later under **Revise**. Unlinked goals stay visible.
- **What could we do?** collects options from across goals. An agent can offer several
  ideas with reasons through its progress tool, or leave a goal without any. **Choose**
  records a direction for later conversations. It starts nothing and grants no permission.
  Each idea has separate controls. **Later** hides it for one day. Unchosen ideas expire
  after seven days by default, sooner for a short-lived request. **Undo choice** returns
  an idea to the available list if still current. See **Evidence and history** for changes.
- **Suggestions** are requests or ideas, not approvals. **Track** adopts one, **Later** hides it
  for a day without extending its expiry, and **Dismiss** moves it to **Dismissed suggestions**.
  Repeating the same idea does not bring it back. You can explicitly track it as a new goal.
  Nothing is sent or scheduled.
- **Revise** updates the outcome, success condition, project, restrictions or decision.
  An earlier note is never an approved plan. A change to the scope or a failed delivery
  puts prior options and choices on hold. Confirm delivery independently before retrying.
  **Finish** requires evidence for the current success condition
  and no pending decision. Failed or unconfirmed delivery also needs an independent receipt.
  **Cancel goal** ends tracking; it does not stop a running agent.
- **This conversation** is OpenClaw’s session goal. Only OpenClaw starts, resumes or stops it.
- Open an activity item for its details. In the original private conversation,
  use `Answer <id>: <answer>` for an open
  question or `Decide <id>: <option-id>` for a pending choice. A bare “yes” does not decide one.

## How continuity works

Work uses the current user message, never the assembled prompt or an assistant reply. The
Gateway must identify the speaker, agent and audience. On hosts that omit the current text
or profile on the prompt hook, Work can join an owner-marked webchat message to that exact
run by its message ID. It does not guess from the last message or the session creator.
If the host cannot provide that evidence, use **New goal**. An unverified tracking request
can at most be shown for review; it never changes existing work.

Work handles `Track a goal: …`, whole-goal cancellations and recognizable restrictions
locally, even without a reply. Name the goal when resuming: a unique match lets a follow-up
like “Defer form testing” update that goal in the same conversation. Cancelling a step
does not cancel the whole goal. A standalone deferral can precede
the next goal in the same conversation. These local rules and subject matching are English
heuristics. A matching private goal adds one short context note before generation; another
eligible chat with the same agent can resume it. Shared context stays in its conversation.
If several outcomes fit, clarify which one. Review the restrictions before acting.

### Automatic discovery and cost

After a verified private turn, even a failed one, Work can check the **one current message**
for a continuing commitment, a useful suggestion or a correction. It sends at most 2,000
characters of user text, not the conversation history. A correction can only narrow one
matching record. A new card needs an exact source quote and a separate grounding and safety
check. Open **Evidence and history** to review the source. Neither a card nor a tracking
decision authorizes action.

This uses the Gateway’s existing models, which may charge for inference. Each eligible
message costs at most one classification request plus, for a candidate card, one tool-free
completion on the agent’s model and one decision request to check it. Work sets a 45-second
overall deadline and does not retry discovery. Set `FREDBOT_WORK_DISCOVERY=off` in the
Gateway environment before startup to disable these extra calls. Explicit tracking,
local restrictions, the UI and the separate activity clerk still work.

Uncertain judgments stay quiet. Oversized inputs, missing attribution or unavailable checks
can leave coverage incomplete. A newer message in the same chat or
a change to the target goal can invalidate a pending correction.
Automatic discovery is not a complete record or a measured guarantee of model accuracy.
Suggestions expire relative to the original message: recognized UTC dates, intervals in
minutes, hours or days, today or tomorrow, otherwise seven days. No reminder is created.

The activity clerk separately asks your configured decision model and the agent's model to
interpret bounded conversation excerpts. Initial activity catch-up covers sessions active in
the last 14 days. Incomplete history is not proof that nothing happened.

## Install and upgrade

Package identity: `@fdsouvenir/fredbot-work`; plugin ID: `fredbot-work`. Publication is a
separate release step. The package targets OpenClaw 2026.10.4 or later; verify audience support
on your target host. Enable **Settings → Labs → Custom plugin UI** for the native page.
Conversation hooks need `plugins.entries.fredbot-work.hooks.allowConversationAccess: true`.
Prompt enrichment also requires that `allowPromptInjection` is not disabled. Review these
permissions first; the plugin does not grant them.

Stop the previous registration before switching plugins. Back up the full state directory and
configuration while stopped. Keep one installation. A fresh install uses `fredbot-work/`;
an existing `falcon-work/` is reused in place. Both directories together, incompatible schemas
(including 1 and 2), and linked data directories are refused. Schema 100 upgrades transactionally
to 101. Do not start the previous binary against schema 101. For rollback, stop Work and restore
the pre-upgrade snapshot, configuration and previous plugin together. Reconcile any newer work
before restoring. Legacy tool names share the same handlers on upgrade; set `legacyTools: false`
in the plugin configuration only after migrating callers.

The private SQLite database contains project and activity records, goals, source IDs, relevant
user wording, evidence and event history. Work does not archive entire transcripts or raw tool
calls. The local decision log rotates at 5 MB and retains one previous file.

[Source](https://github.com/fdsholdings/falcon-suite/tree/main/packages/work) ·
[Review scope](https://github.com/fdsholdings/falcon-suite/issues/81) · CC BY-NC 4.0.
