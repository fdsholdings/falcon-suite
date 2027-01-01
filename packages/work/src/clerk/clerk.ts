import type { Origin, Ticket } from '../store/goals.js';
import { discover } from './discovery.js';
import type { Work, TurnOutcome, ItemKind } from '../store/work.js';
import { CLERK, type Actor, type Outcome } from '../store/types.js';
import { segments } from './pieces.js';
import {
	RUBRIC_VERSION,
	turnBatch,
	same as sameQ,
	done as doneQ,
	YES,
	type Batch,
	type Candidate
} from './questions.js';
import { decideTurn, type Slot, type TurnActions } from './decide.js';
import { WRITER_SYSTEM, writerPrompt, parseEdits, type Edit } from './writer.js';

/** A completed turn: what the person (or automation) asked and what the agent answered. */
export type Turn = {
	source?: Origin;
	agentId: string;
	session: string;
	run: string;
	request: string | null;
	reply: string;
	outcomes: TurnOutcome[];
	at?: string;
	/** Seq of the turn's last transcript entry, when known (catch-up). */
	seq?: number;
};

function privateSpeaker(source?: Origin) {
	return source?.verified &&
		source.audience === 'owner-private' &&
		source.owner.startsWith('person:')
		? source.owner
		: undefined;
}
export type Msg = {
	source?: Origin;
	seq: number;
	role: 'user' | 'assistant';
	text: string;
	at: string;
};

export type Decisions = {
	evaluate(
		batch: { state: unknown; questions: Record<string, unknown> },
		options: {
			agentId?: string;
			purpose: string;
			rubricVersion: string;
			timeoutMs: number;
			signal: AbortSignal;
		}
	): Promise<
		| { status: 'ok'; result: { answers: Record<string, any> } }
		| { status: 'unavailable'; reason: unknown }
	>;
};

export type ClerkDeps = {
	work: Work;
	decisions?: () => Decisions | undefined;
	/** One tool-free completion on the agent's own model. */
	complete?: (
		agentId: string,
		system: string,
		message: string,
		signal?: AbortSignal
	) => Promise<string>;
	/** Sessions of an agent with activity, newest first. */
	sessions: (agentId: string) => { sessionKey: string; sessionId?: string; updatedAt: number }[];
	/** A session's visible messages (user and assistant text), in order. */
	read: (agentId: string, sessionKey: string, sessionId?: string) => Promise<Msg[]>;
	agents: () => string[];
	/** Display names: the agent's, and the person's who started the session (when known). */
	names?: (agentId: string, session: string) => { agent: string; person: string | null };
	log: (line: string) => void;
	logDecision?: (entry: Record<string, unknown>) => void;
	changed: () => void;
};

const MAX_CONVERSATION_CHARS = 40000;
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** Answers as plain numbers: a Noul's probability, a Choice's top option's probability. */
function flatten(raw: Record<string, any>): Record<string, number> {
	const out: Record<string, number> = {};
	for (const [k, v] of Object.entries(raw ?? {})) {
		if (typeof v === 'number') out[k] = v;
		else if (v?.type === 'boolean' && typeof v.probabilityTrue === 'number')
			out[k] = v.probabilityTrue;
		else if (typeof v?.noul === 'number') out[k] = v.noul;
	}
	return out;
}

/** The automation id a session belongs to (`agent:<id>:cron:<automation>`), if any. */
export const automationOf = (session: string) => /:cron:([^:]+)/.exec(session)?.[1] ?? null;

/**
 * The clerk (spec §3): judges each turn with the decision model, acts on the answers in code,
 * and calls the writer for what code cannot settle. It only reads conversations and writes the
 * record; it never sends anything.
 */
export class Clerk {
	/** The previous exchange per session, for the judging context. */
	private readonly previous = new Map<string, { request: string | null; reply: string }>();
	/** Outcomes per session since the last writer pass. */
	private readonly outcomes = new Map<string, TurnOutcome[]>();

	constructor(private readonly d: ClerkDeps) {}

	private get w() {
		return this.d.work;
	}

	/** The scheduler provides exactly one live, attributed user turn. Never run
	 * this over history, assistant responses or the activity writer's excerpts. */
	async discoverTurn(
		agentId: string,
		session: string,
		source: Origin,
		request: string,
		ticket: Ticket,
		signal: AbortSignal,
		stillCurrent: () => boolean
	) {
		if (signal.aborted || !this.w.goals.current(source, ticket) || !stillCurrent()) return;
		const result = await discover(
			this.d,
			{ agentId, session, source, role: 'user', text: request },
			signal
		);
		if (signal.aborted || !stillCurrent()) return;
		if (result.kind === 'none') {
			if (
				result.reason === 'unavailable' ||
				result.reason === 'invalid' ||
				result.reason === 'over-limit'
			) {
				this.w.setMeta(
					'goal_coverage',
					'Partial coverage: a message could not be checked. Review it or add a goal directly.'
				);
				this.d.changed();
			}
			return;
		}
		if (this.w.goals.recordDiscovery(source, request, ticket, result)) this.d.changed();
	}

	private evaluate = async (batch: Batch, purpose: string, agentId?: string) => {
		const decisions = this.d.decisions?.();
		if (!decisions?.evaluate) return null;
		try {
			const r = await decisions.evaluate(batch as never, {
				...(agentId ? { agentId } : {}),
				purpose: `fredbot-work.${purpose}`,
				rubricVersion: RUBRIC_VERSION,
				timeoutMs: 20000,
				signal: AbortSignal.timeout(25000)
			});
			if (r.status !== 'ok') {
				this.d.log(`clerk: decision model unavailable for ${purpose} (${String(r.reason)})`);
				return null;
			}
			return flatten(r.result.answers);
		} catch (error) {
			// A failed call is an error, never a "no" (spec §3.6).
			this.d.log(`clerk: decision model failed for ${purpose}: ${(error as Error).message}`);
			return null;
		}
	};

	private do(
		command: string,
		input: Record<string, unknown>,
		id?: string,
		key?: string,
		actor: Actor = CLERK
	): Outcome {
		const r = this.w.do(
			{ command, ...(id ? { id } : {}), input, ...(key ? { idempotency_key: key } : {}) },
			actor
		);
		if (r.outcome === 'rejected') this.d.log(`clerk: ${command} rejected (${r.code}: ${r.reason})`);
		return r;
	}

	private checkpoint(session: string) {
		return this.w.db
			.prepare('SELECT * FROM clerk_checkpoint WHERE session_key = ?')
			.get(session) as
			| {
					session_key: string;
					agent_id: string;
					last_seq: number;
					marked: string | null;
					attempts: number;
					updated_at: string;
			  }
			| undefined;
	}

	/** Mark a session for the writer with reasons. */
	mark(agentId: string, session: string, reasons: string[]) {
		if (!reasons.length) return;
		const cp = this.checkpoint(session);
		const prior: string[] = cp?.marked ? JSON.parse(cp.marked) : [];
		const marked = JSON.stringify([...new Set([...prior, ...reasons])].slice(0, 20));
		this.w.db
			.prepare(
				`INSERT INTO clerk_checkpoint (session_key, agent_id, last_seq, marked, attempts, updated_at) VALUES (?,?,0,?,0,?)
				 ON CONFLICT (session_key) DO UPDATE SET marked = excluded.marked, updated_at = excluded.updated_at`
			)
			.run(session, agentId, marked, this.w.now());
	}

	marked(): { session: string; agentId: string; reasons: string[] }[] {
		return (
			this.w.db
				.prepare(
					'SELECT session_key, agent_id, marked FROM clerk_checkpoint WHERE marked IS NOT NULL'
				)
				.all() as {
				session_key: string;
				agent_id: string;
				marked: string;
			}[]
		).map((r) => ({ session: r.session_key, agentId: r.agent_id, reasons: JSON.parse(r.marked) }));
	}

	private candidates(session: string): (Slot & { c: Candidate })[] {
		const automation = automationOf(session);
		const job = automation ? this.w.jobForAutomation(automation) : null;
		const items = this.w.sessionItems(session, 8);
		if (job && !items.some((i) => i.id === job)) items.unshift({ id: job, kind: 'job' });
		return items.slice(0, 8).map((it, n) => {
			const v = this.w.views;
			const detail: any =
				it.kind === 'task'
					? v.task(it.id)
					: it.kind === 'project'
						? v.project(it.id)
						: v.job(it.id);
			return {
				slot: `c${n + 1}`,
				id: it.id,
				kind: it.kind,
				c: {
					title: detail?.title ?? '',
					kind: it.kind,
					status: detail?.status_line ?? detail?.status ?? 'open',
					done_when:
						it.kind === 'task'
							? (detail?.done_when ?? '')
							: it.kind === 'project'
								? (detail?.outcome ?? '')
								: (detail?.instructions ?? '')
				}
			};
		});
	}

	/** Remember a turn's outcomes for the writer, from the after_tool_call capture. */
	noteOutcomes(session: string, outcomes: TurnOutcome[]) {
		if (!outcomes.length) return;
		this.outcomes.set(session, [...(this.outcomes.get(session) ?? []), ...outcomes].slice(-100));
	}

	/** End of a turn (spec §3.1): judge it, act on the answers, and mark the session if needed. */
	async judgeTurn(turn: Turn): Promise<TurnActions | null> {
		this.noteOutcomes(turn.session, turn.outcomes);

		const previous = this.previous.get(turn.session) ?? null;
		this.previous.set(turn.session, { request: turn.request, reply: turn.reply });
		if (!turn.reply.trim()) return null;
		const cands = this.candidates(turn.session);
		const pieces = segments(turn.reply)
			.slice(-40)
			.map((p) => p.text);
		const open = this.w.views
			.needsYou(privateSpeaker(turn.source))
			.filter((n) => n.kind === 'question')
			.slice(0, 20)
			.map((n, i) => ({ slot: `q${i + 1}`, id: n.id, prompt: n.prompt }));
		const batch = turnBatch({
			previous,
			request: turn.request,
			reply: turn.reply,
			outcomes: turn.outcomes.map((o) => `${o.kind}: ${o.label}`),
			pieces,
			candidates: cands.map((c) => c.c),
			open: open.map((q) => q.prompt)
		});
		const answers = await this.evaluate(batch, 'turn', turn.agentId);
		if (!answers) {
			this.mark(turn.agentId, turn.session, ['no decision model']);
			return null;
		}
		const automation = automationOf(turn.session);
		const actions = decideTurn({
			answers,
			candidates: cands.map(({ slot, id, kind }) => ({ slot, id, kind })),
			pieces,
			open,
			outcomes: turn.outcomes.length,
			automationJob: automation ? this.w.jobForAutomation(automation) : null
		});
		// A writer or reply can propose completion, but it cannot be the evidence.
		for (const c of [...actions.complete]) {
			const task = this.w.views.task(c.slot.id);
			if (!task || !(await this.confirmed(turn.agentId, task, turn.outcomes)))
				actions.complete.splice(actions.complete.indexOf(c), 1);
		}
		this.apply(turn, actions);
		this.mark(turn.agentId, turn.session, actions.writer);
		this.d.logDecision?.({
			at: this.w.now(),
			event: 'turn',
			rubric: RUBRIC_VERSION,
			session: turn.session,
			run: turn.run,
			answers: Object.fromEntries(
				Object.entries(answers)
					.filter(([k]) => !/^(stands|asks)\./.test(k))
					.map(([k, v]) => [k, Number(v.toFixed(3))])
			),
			actions: {
				...actions,
				file: actions.file.map((f) => f.id),
				complete: actions.complete.map((c) => c.slot.id)
			}
		});
		return actions;
	}

	names(agentId: string, session: string): { agent: string; person: string | null } {
		try {
			const n = this.d.names?.(agentId, session);
			if (n) return n;
		} catch {
			/* fall back to the agent id */
		}
		return { agent: agentId.charAt(0).toUpperCase() + agentId.slice(1), person: null };
	}

	private apply(turn: Turn, a: TurnActions) {
		let changed = false;
		const person = privateSpeaker(turn.source) ?? this.w.owner;
		const key = (s: string) => `clerk:${turn.run}:${s}`;
		for (const item of a.file) {
			this.w.recordEntry({
				agent: `agent:${turn.agentId}`,
				item: { id: item.id, kind: item.kind },
				session: turn.session,
				run: turn.run,
				outcomes: turn.outcomes,
				summary: a.statusLine,
				by: 'work',
				at: turn.at
			});
			if (a.statusLine)
				this.do(
					'set_status_line',
					{ item: item.id, status_line: clip(a.statusLine, 2000) },
					undefined,
					key(`status:${item.id}`)
				);
			changed = true;
		}
		for (const c of a.complete) {
			if (!c.result) continue;
			const r = this.do(
				'complete',
				{
					content: clip(c.result, 12000),
					sources: [
						{ kind: 'session', ref: turn.session, label: 'Reported in the conversation' },
						...turn.outcomes
							.slice(0, 20)
							.map((o) => ({ kind: o.kind, ref: o.ref ?? o.label, label: o.label }))
					]
				},
				c.slot.id,
				key(`complete:${c.slot.id}`)
			);
			changed ||= r.outcome !== 'rejected';
		}
		const task = a.file.find((f) => f.kind === 'task');
		if (a.repeats) {
			this.w.db
				.prepare('UPDATE question SET session_key = ? WHERE id = ?')
				.run(turn.session, a.repeats);
			changed = true;
		} else if (a.raise) {
			const about = a.file[0];
			const r = this.do(
				'raise_question',
				{
					prompt: a.raise,
					impact: `${this.names(turn.agentId, turn.session).agent} asked this in the conversation and the work waits on the answer.`,
					answerable_by: [person],
					session: turn.session,
					...(about ? { targets: [{ kind: about.kind, id: about.id }] } : {})
				},
				undefined,
				key('raise')
			);
			if (r.outcome !== 'rejected' && task)
				this.do(
					'wait',
					{
						waiting_for: clip(a.raise, 12000),
						waiting_on: { kind: 'person', ref: person },
						resume_when: 'The person answers'
					},
					task.id,
					key(`wait:${task.id}`)
				);
			changed ||= r.outcome !== 'rejected';
		} else if (a.waitsOutside && task) {
			const r = this.do(
				'wait',
				{
					waiting_for: clip(a.waitsOutside, 12000),
					waiting_on: { kind: 'external', ref: 'outside' },
					resume_when: 'What it waits on happens'
				},
				task.id,
				key(`waitout:${task.id}`)
			);
			changed ||= r.outcome !== 'rejected';
		}
		if (changed) this.d.changed();
	}

	/** Require independent receipts and an affirmative match to the actual done-when.
	 * Never send a proposed result as evidence for itself. */
	private async confirmed(
		agentId: string,
		t: { title: string; done_when: string },
		outcomes: TurnOutcome[]
	) {
		if (outcomes.some((o) => o.kind === 'message' && o.delivery !== 'confirmed')) return false;
		const proof = outcomes.filter(
			(o) => o.ref && (o.kind === 'commit' || o.delivery === 'confirmed')
		);
		if (!proof.length) return false;
		if (
			/\b(?:send|sent|deliver|delivered|message|email|notify)\b/i.test(t.done_when) &&
			!proof.some((o) => o.delivery === 'confirmed')
		)
			return false;
		const answer = await this.evaluate(
			{
				state: {
					candidates: { c1: { title: t.title, done_when: t.done_when } },
					outcomes: proof,
					reply: ''
				},
				questions: { done: doneQ('c1') }
			},
			'check-done',
			agentId
		);
		return !!answer && (answer.done ?? 0) >= YES;
	}

	/** Chat resolutions are explicit and source-bound. A bare yes, a model score, or
	 * the author of a different session cannot decide something for another person. */
	checkAnswers(source: Origin, message: string) {
		if (
			!source.verified ||
			source.audience !== 'owner-private' ||
			!source.owner.startsWith('person:')
		)
			return;
		const match = /^(answer|decide)\s+([a-f0-9-]{36})\s*:\s*(.+)$/i.exec(message.trim());
		if (!match) return;
		const [, command, id, body] = match;
		const question = command.toLowerCase() === 'answer';
		const n = this.w.views
			.needsYou(source.owner)
			.find(
				(n) =>
					n.id === id &&
					n.session === source.session &&
					n.since <= source.at &&
					n.kind === (question ? 'question' : 'decision')
			);
		if (!n || (!question && !n.options?.some((o) => o.id === body))) return;
		const ref = JSON.stringify([source.session, source.sessionId, source.message]);
		const key = 'clerk-answer:' + source.message + ':' + n.id;
		const r = this.do(
			question ? 'answer' : 'decide',
			question
				? {
						answer: body,
						confidence: 'confirmed',
						sources: [{ kind: 'session', ref, label: 'Answered in chat' }]
					}
				: { option: body, rationale: 'Decided in chat: ' + ref },
			id,
			key,
			{ kind: 'human', id: source.owner }
		);
		if (r.outcome.startsWith('committed')) this.d.changed();
	}

	/** Process the exact source before any writer truncation, even when no reply followed. */
	private capture(msgs: Msg[]) {
		for (const m of msgs) {
			if (m.role !== 'user' || !m.text.trim()) continue;
			if (!m.source || m.text.length > 2000) {
				this.w.setMeta(
					'goal_coverage',
					'Partial history: some turns lacked verified attribution or exceeded the capture limit.'
				);
				continue;
			}
			if (this.w.goals.capture(m.source, m.text.trim()).changed) this.d.changed();
		}
	}

	/** The open record the writer sees: candidates plus everything open, compactly. */
	private recordFor(session: string) {
		const v = this.w.views;
		const linked = new Set(this.w.sessionItems(session, 20).map((i) => i.id));
		const board = v.board();
		const cards = [...board.moving, ...board.waiting];
		const out: unknown[] = [];
		for (const c of cards
			.sort((a, b) => Number(linked.has(b.id)) - Number(linked.has(a.id)))
			.slice(0, 25)) {
			if (c.kind === 'project') {
				const p = v.project(c.id)!;
				out.push({
					id: c.id,
					kind: 'project',
					title: p.title,
					outcome: p.outcome,
					status_line: p.status_line,
					in_this_conversation: linked.has(c.id),
					milestones: p.milestones.map((m) => ({ id: m.id, title: m.title, state: m.state })),
					tasks: [...p.milestones.flatMap((m) => m.tasks), ...p.other_tasks].map((t) => ({
						id: t.id,
						title: t.title,
						status: t.status
					}))
				});
			} else if (c.kind === 'job') {
				const j = v.job(c.id)!;
				out.push({
					id: c.id,
					kind: 'job',
					title: j.title,
					instructions: clip(j.instructions, 600),
					status_line: j.status_line,
					in_this_conversation: linked.has(c.id),
					open_tasks: j.open_tasks.map((t) => ({ id: t.id, title: t.title, status: t.status }))
				});
			} else {
				const t = v.task(c.id)!;
				out.push({
					id: c.id,
					kind: 'task',
					title: t.title,
					done_when: t.done_when,
					status: t.status,
					status_line: t.status_line,
					in_this_conversation: linked.has(c.id)
				});
			}
		}
		// Open Tasks inside Projects or Jobs that this session touched, so the writer can update them.
		for (const id of linked) {
			if (out.some((o: any) => o.id === id)) continue;
			const t = v.task(id);
			if (t && ['open', 'ready', 'in_progress', 'waiting'].includes(t.status))
				out.push({
					id,
					kind: 'task',
					title: t.title,
					done_when: t.done_when,
					status: t.status,
					status_line: t.status_line,
					in_this_conversation: true,
					belongs_to: t.belongs_to?.id ?? null
				});
		}
		return out;
	}

	/** A writer pass over a session (spec §3.4). Returns the number of edits applied, or null if skipped. */
	async writerPass(agentId: string, session: string, force = false): Promise<number | null> {
		const cp = this.checkpoint(session);
		const reasons: string[] = cp?.marked ? JSON.parse(cp.marked) : [];
		if (!reasons.length && !force) return null;

		let msgs: Msg[];
		try {
			msgs = await this.d.read(agentId, session);
		} catch (error) {
			this.d.log(`clerk: could not read ${session}: ${(error as Error).message}`);
			return this.failed(session);
		}
		const from = cp?.last_seq ?? 0;
		const delta = msgs.filter((m) => m.seq > from && m.text.trim()).sort((a, b) => a.seq - b.seq);
		this.capture(delta);
		if (!this.d.complete) return null;
		if (!delta.length) {
			this.done(session, agentId, from);
			return 0;
		}
		let total = 0;
		const observed = this.outcomes.get(session) ?? [];
		for (let start = 0; start < delta.length;) {
			const conversation: { role: string; text: string }[] = [];
			let size = 0;
			while (start < delta.length) {
				const msg = delta[start];
				if (msg.text.length > MAX_CONVERSATION_CHARS) {
					this.w.setMeta(
						'goal_coverage',
						'Partial history: an oversized message stopped a writer pass. Review its source.'
					);
					return this.failed(session);
				}
				if (size + msg.text.length > MAX_CONVERSATION_CHARS) break;
				size += msg.text.length;
				conversation.push({ role: msg.role === 'user' ? 'person' : 'agent', text: msg.text });
				start++;
			}
			const last = delta[start - 1];
			const speakers = new Set(
				delta
					.slice(start - conversation.length, start)
					.filter((m) => m.role === 'user')
					.map((m) => privateSpeaker(m.source))
			);
			const person =
				speakers.size === 1
					? ([...speakers][0] ?? this.w.owner)
					: speakers.size === 0
						? this.w.owner
						: null;
			// Outcomes are not timestamped by transcript sequence. Never borrow a later
			// receipt for a previous chunk, or silently discard a failed delivery.
			const outcomes = start === delta.length ? observed : [];
			const automation = automationOf(session);
			const input = {
				names: this.names(agentId, session),
				reasons: reasons.length ? reasons : ['sweep'],
				record: this.recordFor(session),
				open_questions: this.w.views
					.needsYou(person ?? '')
					.filter((n) => n.kind === 'question')
					.map((n) => ({ id: n.id, prompt: clip(n.prompt, 600) })),
				conversation,
				outcomes: outcomes.map((o) => `${o.kind}: ${o.label}`).slice(-50),
				automation_job: automation ? this.w.jobForAutomation(automation) : null
			};
			let text: string;
			try {
				text = await this.d.complete(agentId, WRITER_SYSTEM, writerPrompt(input));
			} catch (error) {
				this.d.log(`clerk: writer failed for ${session}: ${(error as Error).message}`);
				return this.failed(session);
			}
			const edits = parseEdits(text);
			if (!edits.length && !/"edits"\s*:\s*\[\s*\]/.test(text)) {
				this.w.setMeta(
					'goal_coverage',
					'Partial history: a writer response could not be verified. A retry is pending.'
				);
				return this.failed(session);
			}
			const lastAt = last.at;
			const applied = await this.applyEdits(
				agentId,
				session,
				edits,
				last.seq,
				outcomes,
				Number.isNaN(Date.parse(lastAt)) ? undefined : new Date(lastAt).toISOString(),
				person
			);
			total += applied;
			this.done(session, agentId, last.seq);
			if (start < delta.length) this.mark(agentId, session, ['more transcript']);
			this.d.logDecision?.({
				at: this.w.now(),
				event: 'writer',
				session,
				reasons: input.reasons,
				edits: edits.length,
				applied
			});
			if (applied) this.d.changed();
		}
		if (this.outcomes.get(session) === observed) this.outcomes.delete(session);
		return total;
	}

	private failed(session: string): null {
		this.w.db
			.prepare(
				'UPDATE clerk_checkpoint SET attempts = attempts + 1, updated_at = ? WHERE session_key = ?'
			)
			.run(this.w.now(), session);
		const cp = this.checkpoint(session);
		if (cp && cp.attempts >= 3) {
			this.d.log(`clerk: ${session} failed 3 times; left for the nightly sweep`);
			this.w.db
				.prepare('UPDATE clerk_checkpoint SET marked = NULL WHERE session_key = ?')
				.run(session);
		}
		return null;
	}

	private done(session: string, agentId: string, seq: number) {
		this.w.db
			.prepare(
				`INSERT INTO clerk_checkpoint (session_key, agent_id, last_seq, marked, attempts, updated_at) VALUES (?,?,?,NULL,0,?)
				 ON CONFLICT (session_key) DO UPDATE SET last_seq = max(last_seq, excluded.last_seq), marked = NULL, attempts = 0, updated_at = excluded.updated_at`
			)
			.run(session, agentId, seq, this.w.now());
	}

	/** Check the writer's proposals with Jev (spec §3.3), then apply them through the store. */
	private async applyEdits(
		agentId: string,
		session: string,
		edits: Edit[],
		seq: number,
		outcomes: TurnOutcome[],
		/** When the conversation stretch happened: history lines carry that time, not now. */
		at?: string,
		person: string | null = this.w.owner
	): Promise<number> {
		const keys = new Map<string, { id: string; kind: ItemKind }>();
		const resolve = (ref?: string) => (ref ? (keys.get(ref)?.id ?? ref) : undefined);
		const kindOf = (ref?: string) =>
			ref ? (keys.get(ref)?.kind ?? this.w.kindOf(resolve(ref)!)) : null;
		const ik = (s: string) => `clerk-w:${session}:${seq}:${s}`;
		let applied = 0;
		// One edit per op and target: the writer sometimes repeats itself.
		const seenEdits = new Set<string>();

		// Duplicates: is a proposed new item the same as an open one?
		const creates = edits.filter(
			(e): e is Extract<Edit, { op: 'create_task' | 'create_project' | 'create_job' }> =>
				e.op.startsWith('create_')
		);
		// Open items and work finished this week: a repeat of finished work is not new work either.
		const board = this.w.views.board();
		const open = [
			...board.moving,
			...board.waiting,
			...board.done.map((d) => ({ id: d.id, kind: d.kind, title: d.title, status_line: 'done' }))
		].slice(0, 30);
		const dupOf = new Map<Edit, string>();
		if (creates.length && open.length) {
			const questions: Batch['questions'] = {};
			creates.forEach((_, n) =>
				open.forEach(
					(_, m) => (questions[`same.n${n + 1}.o${m + 1}`] = sameQ(`n${n + 1}`, `o${m + 1}`))
				)
			);
			const a = await this.evaluate(
				{
					state: {
						proposed: Object.fromEntries(
							creates.map((e, n) => [
								`n${n + 1}`,
								{
									kind: e.op.slice(7),
									title: e.title,
									...('done_when' in e ? { done_when: e.done_when } : {}),
									...('outcome' in e ? { outcome: e.outcome } : {})
								}
							])
						),
						open: Object.fromEntries(
							open.map((o, m) => [
								`o${m + 1}`,
								{ kind: o.kind, title: o.title, status: o.status_line }
							])
						)
					},
					questions
				},
				'check',
				agentId
			);
			if (a)
				creates.forEach((e, n) => {
					const hit = open.findIndex((_, m) => (a[`same.n${n + 1}.o${m + 1}`] ?? 0) >= YES);
					if (hit >= 0) dupOf.set(e, open[hit].id);
				});
		}

		for (const e of edits) {
			let r: Outcome | null = null;
			switch (e.op) {
				case 'create_job':
				case 'create_project':
				case 'create_task': {
					const dup = dupOf.get(e);
					if (dup) {
						if (e.key) keys.set(e.key, { id: dup, kind: this.w.kindOf(dup)! });
						this.w.linkSession(dup, this.w.kindOf(dup)!, session);
						continue;
					}
					if (e.op === 'create_job')
						r = this.do(
							'create_job',
							{
								title: clip(e.title, 240),
								instructions: clip(e.instructions, 12000),
								agent: `agent:${agentId}`,
								...(e.status_line ? { status_line: clip(e.status_line, 2000) } : {})
							},
							undefined,
							ik(`job:${e.title}`)
						);
					else if (e.op === 'create_project')
						r = this.do(
							'create_project',
							{
								title: clip(e.title, 240),
								outcome: clip(e.outcome, 12000),
								agent: `agent:${agentId}`,
								...(e.status_line ? { status_line: clip(e.status_line, 2000) } : {}),
								...(e.milestones?.length
									? {
											milestones: e.milestones.slice(0, 20).map((m) => ({
												title: clip(m.title, 240),
												success_condition: clip(m.success_condition, 12000)
											}))
										}
									: {})
							},
							undefined,
							ik(`project:${e.title}`)
						);
					else {
						const project = resolve(e.project);
						const job = resolve(e.job);
						r = this.do(
							'create_task',
							{
								title: clip(e.title, 240),
								description: clip(e.description || e.title, 12000),
								done_when: clip(e.done_when, 12000),
								agent: `agent:${agentId}`,
								...(project && kindOf(e.project) === 'project'
									? { project, ...(e.milestone ? { milestone: e.milestone } : {}) }
									: {}),
								...(job && kindOf(e.job) === 'job' ? { job } : {}),
								...(e.status_line ? { status_line: clip(e.status_line, 2000) } : {})
							},
							undefined,
							ik(`task:${e.title}`)
						);
						if (r.outcome.startsWith('committed') && 'id' in r && r.id)
							this.do('start', {}, r.id, ik(`start:${r.id}`));
					}
					if (r && 'id' in r && r.id && e.key)
						keys.set(e.key, { id: r.id, kind: e.op.slice(7) as ItemKind });
					if (r && 'id' in r && r.id) this.w.linkSession(r.id, e.op.slice(7) as ItemKind, session);
					break;
				}
				case 'attach_task':
					r = this.do(
						'attach_task',
						{
							...(resolve(e.project) ? { project: resolve(e.project) } : {}),
							...(e.milestone ? { milestone: e.milestone } : {}),
							...(resolve(e.job) ? { job: resolve(e.job) } : {}),
							reason: 'Filed by Fredbot Work'
						},
						resolve(e.task),
						ik(`attach:${e.task}`)
					);
					break;
				case 'promote_to_project':
					r = this.do(
						'promote_to_project',
						{ outcome: clip(e.outcome, 12000) },
						resolve(e.task),
						ik(`promote:${e.task}`)
					);
					break;
				case 'status_line':
					if (resolve(e.item))
						r = this.do(
							'set_status_line',
							{ item: resolve(e.item), status_line: clip(e.text, 2000) },
							undefined,
							ik(`status:${e.item}`)
						);
					break;
				case 'complete': {
					const id = resolve(e.task)!;
					if (seenEdits.has(`complete:${id}`)) break;
					seenEdits.add(`complete:${id}`);
					const t = this.w.views.task(id);
					if (!t || t.status === 'completed') break;
					if (!(await this.confirmed(agentId, t, outcomes))) break;
					r = this.do(
						'complete',
						{
							content: clip(e.result, 12000),
							sources: outcomes
								.filter((o) => o.ref)
								.slice(0, 20)
								.map((o) => ({ kind: o.kind, ref: o.ref, label: o.label }))
						},
						id,
						ik(`complete:${id}`)
					);
					break;
				}
				case 'wait':
					if (e.on === 'person' && !person) break;
					r = this.do(
						'wait',
						{
							waiting_for: clip(e.waiting_for, 12000),
							waiting_on:
								e.on === 'person'
									? { kind: 'person', ref: person }
									: { kind: 'external', ref: clip(e.who || 'outside', 1000) },
							resume_when: e.on === 'person' ? 'The person answers' : 'What it waits on happens'
						},
						resolve(e.task),
						ik(`wait:${e.task}`)
					);
					break;
				// A writer can describe a milestone but not verify success on the owner's behalf.
				case 'raise_question': {
					if (!person) break;
					const about = resolve(e.about);
					const kind = kindOf(e.about);
					r = this.do(
						'raise_question',
						{
							prompt: clip(e.prompt, 2000),
							impact: clip(e.impact || 'The work waits on this.', 2000),
							answerable_by: [person],
							session,
							...(about && kind ? { targets: [{ kind, id: about }] } : {})
						},
						undefined,
						ik(`q:${e.prompt.slice(0, 60)}`)
					);
					break;
				}
				case 'finding': {
					const about = resolve(e.about);
					const kind = kindOf(e.about);
					r = this.do(
						'record_finding',
						{
							conclusion: clip(e.conclusion, 12000),
							confidence: e.confidence ?? 'supported',
							sources: [{ kind: 'session', ref: session }],
							...(about && kind ? { targets: [{ kind, id: about }] } : {})
						},
						undefined,
						ik(`f:${e.conclusion.slice(0, 60)}`)
					);
					break;
				}
				case 'entry': {
					const id = resolve(e.item);
					const kind = id ? this.w.kindOf(id) : null;
					if (
						id &&
						kind &&
						this.w.recordEntry({
							agent: `agent:${agentId}`,
							item: { id, kind },
							session,
							run: ik(`entry:${id}`),
							outcomes: [],
							summary: clip(e.summary, 2000),
							by: 'work',
							at
						})
					)
						applied++;
					continue;
				}
			}
			if (r && r.outcome !== 'rejected' && r.outcome !== 'noop') applied++;
		}
		return applied;
	}

	/** Split a transcript into turns: each person message with the agent's last text before the next. */
	static turns(
		msgs: Msg[]
	): { request: string; reply: string; seq: number; at: string; source?: Origin }[] {
		const out: { request: string; reply: string; seq: number; at: string; source?: Origin }[] = [];
		for (let i = 0; i < msgs.length; i++) {
			if (msgs[i].role !== 'user' || !msgs[i].text.trim()) continue;
			let j = i + 1;
			let reply = '';
			let seq = msgs[i].seq;
			while (j < msgs.length && msgs[j].role !== 'user') {
				if (msgs[j].text.trim()) {
					reply = msgs[j].text;
					seq = msgs[j].seq;
				}
				j++;
			}
			out.push({
				...(msgs[i].source ? { source: msgs[i].source } : {}),
				request: msgs[i].text,
				reply,
				seq,
				at: msgs[i].at
			});
		}
		return out;
	}

	/**
	 * Catch-up (spec §8): read every session with activity in the window, oldest activity first; judge its
	 * recent turns and run the writer where needed. Resumes from checkpoints after a restart.
	 */
	async catchUp(days = 14, turnsPerSession = 30, signal?: AbortSignal) {
		const since = Date.now() - days * 864e5;
		const queue: { agentId: string; sessionKey: string; sessionId?: string; updatedAt: number }[] =
			[];
		for (const agentId of this.d.agents())
			for (const s of this.d.sessions(agentId))
				if (s.updatedAt >= since && !/:heartbeat|:hook:/.test(s.sessionKey))
					queue.push({ agentId, ...s });
		queue.sort((a, b) => a.updatedAt - b.updatedAt);
		const progress = { read: 0, total: queue.length, done: false, started_at: this.w.now() };
		this.w.setMeta('catchup', JSON.stringify(progress));
		this.d.changed();
		let failed = 0;
		for (const s of queue) {
			if (signal?.aborted) return;
			const cp = this.checkpoint(s.sessionKey);
			try {
				const msgs = await this.d.read(s.agentId, s.sessionKey, s.sessionId);
				const unread = msgs
					.filter((m) => m.seq > (cp?.last_seq ?? 0))
					.sort((a, b) => a.seq - b.seq);
				this.capture(unread);
				const fresh = Clerk.turns(unread);
				const chunk = Math.max(1, turnsPerSession);
				for (let offset = 0; offset < fresh.length; offset += chunk) {
					for (const t of fresh.slice(offset, offset + chunk)) {
						if (signal?.aborted) return;
						await this.judgeTurn({
							agentId: s.agentId,
							session: s.sessionKey,
							run: `catchup:${s.sessionKey}:${t.seq}`,
							request: t.request,
							source: t.source,
							reply: t.reply,
							outcomes: [],
							at: new Date(t.at).toISOString(),
							seq: t.seq
						});
					}
				}
				if (fresh.length && (await this.writerPass(s.agentId, s.sessionKey, true)) === null)
					failed++;
			} catch (error) {
				failed++;
				this.d.log(`clerk: catch-up skipped ${s.sessionKey}: ${(error as Error).message}`);
			}
			progress.read++;
			this.w.setMeta('catchup', JSON.stringify(progress));
			this.d.changed();
		}
		// Sessions that failed are tried again at the next start; finished ones are not re-read.
		if (failed) {
			this.d.log(`clerk: catch-up left ${failed} session(s) for the next start`);
			this.w.setMeta(
				'catchup',
				JSON.stringify({ ...progress, read: progress.read - failed, done: false, failed })
			);
			this.d.changed();
			return;
		}
		progress.done = true;
		this.w.setMeta('catchup', JSON.stringify(progress));
		this.w.setMeta('catchup_done_at', this.w.now());
		this.d.changed();
	}

	/** Nightly (spec §3.1): writer passes for sessions left behind, then the tidy-up. */
	async nightly(signal?: AbortSignal) {
		for (const m of this.marked()) {
			if (signal?.aborted) return;
			await this.writerPass(m.agentId, m.session);
		}
		const since = Date.now() - 2 * 864e5;
		for (const agentId of this.d.agents())
			for (const s of this.d.sessions(agentId)) {
				if (signal?.aborted) return;
				if (s.updatedAt < since) continue;
				const cp = this.checkpoint(s.sessionKey);
				if (cp && Date.parse(cp.updated_at) >= s.updatedAt) continue;
				await this.writerPass(agentId, s.sessionKey, true);
			}
	}
}

export type { TurnActions };
