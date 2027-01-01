# Fredbot Work — outcomes and activity

[Review scope](https://github.com/fdsholdings/falcon-suite/issues/81) ·
[Commands](https://github.com/fdsholdings/falcon-suite/blob/main/docs/work-commands.md)

## 1. Purpose

Work tracks **what remains to be achieved**, separately from what happened in each run.
The owner can link an outcome to an existing project without copying private corrections
to a gateway-wide project record. The owner, agent, audience, outcome, success condition,
restrictions, pending decision, next safe step, delivery state and evidence are read from
one versioned record by Home, the agent tools and the next eligible prompt.

“This conversation” is the host's session goal. Work never creates, resumes, cancels or
changes that control. Work records are not standing behavior or execution permissions.

### From conversation to outcome

1. The current user message must have an admission or run ID. Verify the agent, trusted
   sender and host-provided audience. A private profile can continue across conversations
   with that agent. A conversation audience is bound to the exact session and incarnation.
   External channel IDs are namespaced and never treated as UI profile IDs. Missing
   provenance allows at most a tentative suggestion. System and delegated inputs are ignored.
2. Detect explicit tracking requests, constrained requests, timed ideas and narrowings locally.
   The rules are intentionally conservative and English only. A normal events lookup or a
   bare approval is not a suggestion. Ignore duplicate source IDs and older revisions. Apply
   a new restriction even to a repeated subject before the assistant answers. Keep earlier
   restrictions unless the owner deliberately revises them. Ask on ambiguous matches.
3. Suggestions expire from the source time: explicit UTC dates, minutes, hours, days, today
   or tomorrow, otherwise seven days. Later hides an item for one day, not beyond expiry.
   Dismissal and cancellation are terminal for passive repeats. Track preserves restrictions
   and creates no new execution authority. Neither a schedule nor an automatic retry exists.
4. The append-only prompt note is bounded to one relevant active record. It identifies the
   record as data, not instructions, and gives precedence to the current correction.
   Oversized messages and missing history are reported rather than silently trusted.
5. An agent can record progress against the observed version. The owner can revise, cancel
   or verify the current success condition with evidence. A pending decision blocks Finish.
   Failed or unconfirmed delivery also requires an independent receipt from the owner.
   A different successful send, tool invocation or writer claim cannot clear the failure.

## 2. Vocabulary

| Word          | What it is                                                                                        | Ends?                 |
| ------------- | ------------------------------------------------------------------------------------------------- | --------------------- |
| **Job**       | An ongoing duty an agent carries out ("watch the support inbox and draft a reply to everything"). | No (paused, retired)  |
| **Project**   | A bounded outcome that takes several deliverables, reached through ordered Milestones.            | Yes                   |
| **Milestone** | A checkpoint in one Project, with an observable success condition.                                | Yes                   |
| **Task**      | One deliverable with a definition of done. Standalone, or part of exactly one Project or Job.     | Yes                   |
| **Question**  | Something the agent needs to know from the person.                                                | When answered         |
| **Decision**  | A choice the person has to make between options.                                                  | When decided          |
| **Finding**   | Something learned that is worth keeping, with evidence.                                           | Retracted, superseded |

Every Job, Project and Task carries a **status line**: one plain sentence, written by the clerk,
saying where it stands ("Parsing done; 2 decisions open on the import step").

**Choosing between them.** A Task is one thing you could tick off in a sentence. If saying what
"done" means takes a list, or the work spans days with checkpoints, it is a Project. If it never
finishes, it is a Job. Getting this wrong at first is cheap: the clerk turns a Task that grows a
second deliverable into a Project, keeping its history, and folds a Project that turns out to be one
deliverable back into a Task.

**Removed:** Areas, Objectives, KPIs and Objective reviews, Asks, discussion sessions, and
Warnings as a separate concept. "Needs you" is simply the open Questions and Decisions.

## 3. The clerk

The clerk is how the record gets written. It is part of the plugin, not an OpenClaw agent: no
entry in the Agents list, no session of its own, no tools. It works as a **cascade**:

1. **Judge.** The Office's decision model (Jev) answers small typed questions about what just
   happened, in one bundled request per event.
2. **Decide.** Code turns those answers into actions through explicit truth tables (§3.3).
3. **Write.** Only when the answers call for new words, or leave a question unsettled, does a
   language model (the **writer**) draft them.
4. **Check.** Jev checks what the writer proposed before Work applies it.

Jev makes judgments; code makes decisions. Routine filing (which item this belongs to, whether it
is finished, where it now stands, whether the person is needed) is done by Jev and code, and can be
measured. The writer is called for what only it can do: a title and done-when for new work, a
Project's shape, and cases Jev leaves unsettled. This follows the TypeSafe integration guidance
(`typesafe-ai/skills`, `skills/typesafe-ai/SKILL.md`).

### 3.1 Events

| Event                                                                                                               | What runs                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Turn ended** (`agent_end`)                                                                                        | The hook only records the turn and enqueues it. A few seconds later, on the plugin service's scheduler, Jev judges the turn (§3.2) and code acts on the answers. |
| **The person sent a message** (seen in `before_prompt_build`)                                                       | Apply explicit corrections and check exact replies. Return scoped context when relevant.                                                                         |
| **Session idle** (10 minutes with no new turn, no run in progress), **before compaction**, **session end or reset** | The writer runs for the session, but only if a turn left work for it (§3.3).                                                                                     |
| **Nightly**                                                                                                         | A sweep for anything missed, then a tidy-up of open items (§3.2).                                                                                                |
| **Catch-up** on first start (§8)                                                                                    | Each turn in each session is judged, then the writer runs where it is needed.                                                                                    |

Running the judging on the service scheduler, not inside the hook, keeps model calls out of the
turn's own authority window. Calls made from inside hooks failed there under Work 5 ("caller
authority is no longer active").

### 3.2 Questions

All question wording, criteria and thresholds live in one module with the evaluation harness in
`eval/`, under a versioned rubric, as in Work 5. Each question asks for **one judgment** a person
could make at a glance. Questions that share state go in one request. Questions that only matter in
some cases are asked anyway in the same request, and code reads them only when it needs them.

**The state** for a turn is: the person's message (if a person started it) with who sent it; the
agent's reply; the outcomes the hooks noted (commits, pushes, PRs, releases, installs, messages
sent, files written, config changes); the reply split into pieces (sentences and list items, code
removed); and the session's **candidate items**. These are the open Jobs, Projects and Tasks
already linked to this session, plus the automation's Job if one started it, at most eight, each
with title, status line and done-when. Names, not ids.

**At the end of a turn** (yes/no unless marked):

- `work_asked` — Does `request` ask the agent to do a piece of work?
- `work_reported` — Does `reply` report that a piece of work was finished or delivered?
- `work_planned` — Does `reply` lay out several steps of work still to come?
- `needs_person` — Does `reply` ask the person for something the work cannot continue without?
- `waits_outside` — Does `reply` say the work is waiting on something other than the person (a
  third party, a system, a date)?
- `new_work` — Does `request` ask for a piece of work that is none of the items in `candidates`?
- `any_item` — Is this exchange part of the work on any of the items in `candidates`? This is the
  companion question for "nothing fits".
- per candidate `c`: `about.c` — Is this exchange part of the work on `candidates.c`? and `done.c` —
  Does this exchange show that `candidates.c.done_when` is met?
- per piece `p`: `asks.p` — Is `pieces.p` part of what `reply` asks the person to give, decide or
  do? (measured: F1 0.84) and `stands.p` — Does `pieces.p` say where the work now stands?
- per open Question or Decision `q` for the person: `repeats.q` — Does `reply` ask for the same
  thing as `open.q`?

**Chat answers** are not model judgments. Require `Answer <question-id>: <answer>` or
`Decide <decision-id>: <option-id>` in the original private session from the named person.
Record the source message ID. A summary cannot impersonate the owner.

**Checking the writer**, per proposed new item `n` and each open item `o`: `same.n.o` — Is
`proposed.n` the same piece of work as `open.o`? Per proposed completion, `done.c` on the evidence.
Per proposed Question, `needs_person` on the pieces it came from.

**Nightly**, per open item with no activity for 3 days, over its last timeline entries:
`finished` — Do these entries show the work was finished? and `dropped` — Do these entries show
the work was dropped or no longer wanted?

### 3.3 Decisions in code

Thresholds start at Jev's guidance: **at least 0.7 is yes, at most 0.3 is no**, and anything
between is **unsettled**. Confidence is never used as the gate. Every action below records the
answers it acted on.

**End of a turn:**

| Answers                                                                                                | Action                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `work_asked` no, `work_reported` no and no outcomes                                                    | Nothing is filed. The turn counts on the session's linked items, if any.                                                               |
| `any_item` yes, one or more `about.c` yes                                                              | File the turn's timeline entry and outcomes under each such item. If a `stands.p` is yes, the best one becomes the item's status line. |
| …and `done.c` yes and `work_reported` yes                                                              | Propose completion only. Require an independent receipt and an affirmative check against the task’s done-when.                         |
| (`work_asked` or `work_reported` yes, or outcomes present) and (`new_work` yes, or every `about.c` no) | New work: mark the session for the writer.                                                                                             |
| `work_planned` yes                                                                                     | Mark the session for the writer (it may be a Project with Milestones).                                                                 |
| `needs_person` yes, the session's work is an item, and no `repeats.q` is yes                           | Raise a Question now: its text is the pieces with `asks.p` yes, and its session is this one. Mark the item waiting on the person.      |
| `needs_person` yes and some `repeats.q` yes                                                            | Link this session to that Question; raise nothing new.                                                                                 |
| `waits_outside` yes                                                                                    | Mark the item waiting; the reason is the `stands.p` piece.                                                                             |
| `any_item` or any `about.c` unsettled                                                                  | Mark the session for the writer.                                                                                                       |

**Completion:** Both the turn judge and writer check observed commit or delivery receipts,
not the proposed result, against the current done-when. Unverified or failed sends and
missing judgments block automatic completion. The activity clerk cannot close a goal.

**Checking the writer:** `same.n.o` yes turns a proposed new item into an update of `o`. A proposed
completion or Question whose check is not yes is dropped and logged.

**Nightly:** `finished` yes or `dropped` yes marks the item for the writer to close, with the reason.

Every combination has an outcome. When nothing above matches, the turn is filed under the
session's single linked item if there is one, and otherwise marked for the writer.

### 3.4 The writer

The writer runs on the session agent's own model through `api.runtime.subagent.complete`: one
tool-free call, with no Work model setting and no override. It receives only what it needs: the
conversation since the session's checkpoint (`readVisibleSessionTranscriptMessageEntries`), the
outcomes, the candidate items Jev scored above 0.3, and why it was called. It returns a list of
**edits**:

- create or reshape a Job, Project, Milestone or Task; attach a Task to a Project or Job;
- a title, description and done-when for new work; a plan; a result;
- a status line where Jev found no piece that says where things stand;
- a Question Jev's pieces could not express;
- a Finding;
- the session's timeline sentence where Jev's filing left none.

Edits go through the Jev check (§3.3), then through the same store commands the tools use.

### 3.5 Rules

- **One deliverable, one Task.** A session that did three things produces three Tasks, not one
  umbrella Task.
- **Update before creating.** Jev's routing and the `same` check enforce it.
- **Jobs file themselves.** A session started by an automation linked to a Job puts its work under
  that Job without asking.
- **Entries made by people and agents win.** Work never overwrites a field a person or agent set
  after Work last wrote it; it can only add to it. Everything Work writes is marked as written by
  Work.
- **Never acts.** The clerk only reads conversations and writes records. It sends no messages,
  wakes no agent and changes no conversation.
- **Corrections are labels.** When a person or agent changes something Work wrote, the change and
  the answers behind the original are logged as a labelled example for the evaluation set.

### 3.6 Checkpoints, failure and fallback

- Checkpoint each chronological chunk after its edits. Entries over the writer budget stop that pass rather than advancing over unseen input. A writer pass that fails leaves the checkpoint unmoved and is retried at the next
  trigger, up to three times, before the session is left for the nightly sweep.
- A failed Jev call is an error, never a "no". The turn is marked for the writer.
- Edits are validated individually; an invalid one is dropped and logged.
- Judging and writing run on a service-scheduler queue, newest first, within the plugin's
  background budget.
- **Without a decision model**, every marked session goes to the writer at idle and the Jev check
  is skipped. Work still fills itself in, more slowly and at higher cost.

## 4. Data model

One private SQLite database per Gateway, append-only event log of every command (actor, time,
before/after), optimistic versions and idempotency keys as before.

Kept from Work 5: `project`, `milestone`, `task` with `task_definition`, `task_plan` and
`task_result` (immutable revisions), `question`, `answer`, `decision`, `finding`, `link`,
`timeline_entry`, `event`, `receipt`.

Changed:

- `task`: drop `area_id`; add `job_id`. A Task has a `project_id`, a `job_id`, or neither, never
  both. Add `status_line` and `status_line_at`. Drop `session_set_by`.
- `project`: drop `area_id`; add `status_line` and `status_line_at`. Drop `session_key` and
  `session_set_by`.
- `question`, `decision`: add `session_key`, the session the item came from (the most recent one if
  it came up in several).

New:

- `goal` — versioned private outcome or suggestion, optionally referencing a project. Uses
  the existing immutable event history, not the shared project title or search index.
- `goal_source` — replay fence keyed by session, message ID and scope.
- `job` — `id`, `title`, `instructions`, `status` (`active` · `paused` · `retired`), `agent`,
  `status_line`, `status_line_at`, `created_at`, `version`.
- `job_automation` — `job_id`, `automation_id`: the OpenClaw automations that run the Job. Work
  never schedules anything itself.
- `task_session` — `task_id`, `session_key`, `first_seen_at`, `last_seen_at`: where a Task's work
  happened. It feeds "3 sessions" and the session chips.
- `clerk_checkpoint` — `session_key`, `agent_id`, `last_entry_id`, `last_entry_at`, `attempts`,
  `updated_at`.
- `written_by` — which fields of which objects the clerk last wrote, and when, so the precedence
  rule in §3.3 can be enforced.

Removed: `area`, `objective`, `kpi`, `kpi_reading`, `review`, `ask`, `session_task`,
`session_parent`, `work_recorded`.

## 5. Agent interface

Only relevant scoped goals enrich eligible turns. Tools:

- `fredbot_work_read` — read Home, goals, an item or search.
- `fredbot_work_goal` — record progress against an active goal's current version.
- `fredbot_work_plan` — create or extend a Project with Milestones and Tasks.
- `fredbot_work_task` — create, start, wait, resume, complete or abandon a Task.
- `fredbot_work_job` — create, edit, pause, resume or retire a Job, and link its automations.
- `fredbot_work_ask` — raise a Question or Decision for the person.
- `fredbot_work_finding` — record a Finding.
- `fredbot_work` — any other command.

Everything an agent writes through a tool counts as an agent entry (§3.3).

## 6. Pages

Work is a native Control UI page. The signed-in owner can create, revise, cancel and
verify a goal; suggestions have Track, Later and Dismiss controls. Activity remains readable.

### Home

Goals and Suggestions lead, followed by the existing sections:

1. **Needs you** — one card per open Question or Decision: the item it concerns, the question in
   one sentence, and a clickable chip for the session it came from. A session that no longer exists
   shows greyed out and cannot be clicked.
2. **Everything in motion** — a three-column board: **Moving**, **Waiting**, **Done this week**.
   Each Job and each Project is one card with its Tasks inside, and only standalone Tasks get their
   own card. A card shows its type, title, status line, current Milestone for a Project, and a
   footer with sessions, last activity and agent. Items in Needs you are not repeated on the board.
3. **What happened since your last visit** — a bulleted list with a thin guide line, newest first:
   one sentence per entry with a muted attribution ("— Helper, 2h ago").

### Project

Header (kind, title, status line, meta), then Needs you for this Project, Milestones as a stepper
(achieved, current, upcoming) with their Tasks, and What happened. Side column: Outcome, Sessions,
Findings.

### Task

Header, then Done when, Plan, What happened with evidence chips (commit, file, PR), and Result.
Side column: Sessions, what it belongs to, open Questions.

### Job

Header, then Needs you, Open tasks, Done this week (collapsed) and What happened. Side column:
Instructions, and Automations with their triggers and last run.

The Objectives, Areas & Projects and Activity tabs are removed.

## 7. Hooks

- `before_prompt_build` captures the current user input before generation. It never
  treats the composed prompt as a user request. A relevant note uses `appendContext`.
- `after_tool_call` records failed, unknown or explicitly confirmed message outcomes
  immediately. It does not copy tool parameters or error bodies into the record.
- `agent_end` enqueues successful replies for activity judging and arms the idle timer.
  A missing or unsuccessful reply cannot suppress a correction.
- `before_compaction` and `session_end` trigger the writer for marked sessions.

## 8. Install and catch-up

See the [package guide](https://github.com/fdsholdings/falcon-suite/blob/main/packages/work/README.md)
for permissions, safe upgrade and rollback. In-place migration from schema 100 to 101 is
transactional. Stop on unsupported schemas, linked stores or conflicting directories.
Never run both installations. The previous tool names are compatibility aliases, not a
second service.

Initial catch-up considers sessions active in the last 14 days. Read each session in order,
including unanswered requests. Judge in batches of up to 30 turns and write in chronological
chunks of at most 40,000 characters. Historical goal capture also needs direct-session,
owner, profile, origin and exact source evidence. Never substitute a session creator for the
speaker. Missing attribution can leave historical goals incomplete even after activity
catch-up finishes.

## 9. Verification and limits

From the repository root after dependencies are available:

```sh
npm run build --workspace packages/work
npm run validate --workspace packages/work
npm test --workspace packages/work
node --test packages/work/test/outcomes.test.mjs
```

The anonymized replays feed the registered hooks, SQLite, validated operations, a mounted
DOM, then a fresh registration. They cover restricted repeats, cancellation without a reply,
a stale idea, an ordinary lookup, wrong-speaker decisions, timed adoption, deferral,
dismissal, failed delivery and an existing store. These are deterministic integration checks,
not a live Gateway rollout, browser compatibility test or a measure of model quality. Test
the target host and legacy policies with synthetic data before release. Keep private
conversation history out of the repository.
