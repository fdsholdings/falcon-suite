import { getToolPluginMetadata } from 'openclaw/plugin-sdk/tool-plugin';
import {
	defineFeaturePlugin,
	type FeatureInvocationContext
} from 'openclaw/plugin-sdk/feature-plugin';
import * as transcripts from 'openclaw/plugin-sdk/session-transcript-runtime';
import { contract as base, legacyTools } from './contract.js';
import { PLUGIN_ID } from './identity.js';
import type { Work, TurnOutcome } from './store/work.js';
import { currentWork, dataDir, startWork, upgraded } from './plugin/runtime.js';
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Actor, Envelope } from './store/types.js';
import type { Origin, GoalChange, Ticket } from './store/goals.js';
import {
	admitted,
	historical,
	sameToolScope,
	sameDeliveryRequester,
	type DeliveryRequester,
	currentInput,
	privateInput,
	type UserInput,
	type Hook
} from './plugin/scope.js';
import { outcome } from './plugin/outcomes.js';
import { currentHuman } from './plugin/identity.js';
import { Clerk, type Msg } from './clerk/clerk.js';

/** How long a session stays quiet before the writer looks at it (spec §3.1). */
const IDLE_MS = 10 * 60 * 1000;

type Receipt = {
	outcome: TurnOutcome;
	callId?: string;
	sessionId?: string;
	requester?: DeliveryRequester;
};

type RunState = {
	runId: string;
	sessionId?: string;
	outcomes: TurnOutcome[];
	pending: Receipt[];
	receiptIds: Set<string>;
	request: string | null;
	source?: Origin;
	goal?: string;
	ticket?: Ticket;
	done: boolean;
};

/** Who is calling: the agent behind a tool call, or the signed-in person behind the Control UI. */
function actorFor(context: FeatureInvocationContext): Actor {
	if (context.source === 'tool') {
		const agentId = context.tool.agentId;
		if (!agentId) throw new Error('Fredbot Work needs the calling agent');
		return { kind: 'agent', id: `agent:${agentId}` };
	}
	const human = currentHuman();
	if (human) return human;
	if (context.source === 'session-action') {
		const scopes = context.action.client?.scopes ?? [];
		if (scopes.some((s) => s.startsWith('operator.')))
			return { kind: 'human', id: 'person:gateway-owner' };
	}
	throw new Error('Fredbot Work needs a signed-in person');
}

/** A retried tool call carries the same id, so its key makes the retry a no-op. */
function envelopeFor(
	e: {
		command: string;
		id?: string;
		expected_version?: number;
		idempotency_key?: string;
		input?: Record<string, unknown>;
	},
	context: FeatureInvocationContext,
	suffix = ''
): Envelope {
	return {
		...e,
		idempotency_key:
			e.idempotency_key ??
			(context.source === 'tool' ? `tool:${context.toolCallId}${suffix}` : undefined)
	};
}

const invalid = (reason: string) => ({
	outcome: 'rejected' as const,
	code: 'invalid_input',
	reason
});

/** `person:x`, `agent:x`, a Task id, or anything else (external). */
function waitingOn(w: Work, ref: unknown) {
	const r = typeof ref === 'string' ? ref : '';
	if (r.startsWith('person:')) return { kind: 'person', ref: r };
	if (r.startsWith('agent:')) return { kind: 'agent', ref: r };
	if (r && w.kindOf(r) === 'task') return { kind: 'work', ref: r };
	return { kind: 'external', ref: r || 'unspecified' };
}

/** Ids of the things a Question, Decision or Finding is about, with their kinds. */
function targetsFor(
	w: Work,
	ids: unknown
): { list: { kind: string; id: string }[] } | { error: string } {
	const list: { kind: string; id: string }[] = [];
	for (const id of (ids as string[] | undefined) ?? []) {
		const kind =
			w.kindOf(id) ??
			(w.db.prepare('SELECT 1 FROM milestone WHERE id = ?').get(id) ? 'milestone' : null);
		if (!kind) return { error: `about: ${id} is not a Job, Project, Milestone or Task` };
		list.push({ kind, id });
	}
	return { list };
}

const textOf = (content: unknown): string =>
	typeof content === 'string'
		? content
		: Array.isArray(content)
			? content
					.filter((p) => p?.type === 'text' && typeof p.text === 'string')
					.map((p) => p.text)
					.join('\n')
			: '';

const feature = defineFeaturePlugin({
	contract: base,
	name: 'Fredbot Work',
	description: 'A record of what your agents do for you, kept from your conversations.',
	setup(api, events) {
		const runs = new Map<string, RunState>();
		const runtime = api.runtime as any;
		const log = (line: string) => api.logger?.info?.(`Fredbot Work ${line}`);
		const maybe = (): Work | null => {
			try {
				return currentWork();
			} catch (error) {
				api.logger?.warn?.(`Fredbot Work unavailable: ${(error as Error).message}`);
				return null;
			}
		};
		const changed = () => {
			try {
				events.emit('changed', { at: new Date().toISOString() });
			} catch {
				/* best effort */
			}
		};
		const scopeKey = (agent: string, session: string, id: string) =>
			JSON.stringify([agent, session, id]);
		const runState = (id: string | undefined, ctx: Hook): RunState | null => {
			if (!id || !ctx.agentId || !ctx.sessionKey || (ctx.runId && id !== ctx.runId)) return null;
			const key = scopeKey(ctx.agentId, ctx.sessionKey, id);
			let s = runs.get(key);
			if (!s) {
				s = {
					runId: id,
					outcomes: [],
					pending: [],
					receiptIds: new Set(),
					request: null,
					done: false
				};
				runs.set(key, s);
				if (runs.size > 500) runs.delete(runs.keys().next().value as string);
			}
			if (s.sessionId && ctx.sessionId && s.sessionId !== ctx.sessionId) return null;
			return s;
		};

		/** Every judgment and writer pass, logged for review and labelling; rotated at 5 MB. */
		function logDecision(entry: Record<string, unknown>) {
			try {
				const dir = dataDir();
				mkdirSync(dir, { recursive: true, mode: 0o700 });
				const file = path.join(dir, 'decisions.jsonl');
				if (existsSync(file) && statSync(file).size > 5_000_000)
					renameSync(file, path.join(dir, 'decisions.1.jsonl'));
				appendFileSync(file, JSON.stringify(entry) + '\n', { mode: 0o600 });
			} catch (error) {
				log(`decision log failed: ${(error as Error).message}`);
			}
		}

		const agents = (): string[] => {
			const cfg = (api as { config?: any }).config;
			const ids = new Set<string>();
			for (const a of cfg?.agents?.list ?? []) if (a?.id) ids.add(a.id);
			for (const id of Object.keys(cfg?.agents?.entries ?? {})) ids.add(id);
			if (!ids.size) ids.add('main');
			return [...ids];
		};

		let clerk: Clerk | null = null;
		const getClerk = (): Clerk | null => {
			const work = maybe();
			if (!work) return null;
			if (clerk && (clerk as any).d.work === work) return clerk;
			clerk = new Clerk({
				work,
				decisions: () => runtime?.decisions,
				complete: runtime?.subagent?.complete
					? async (agentId, system, message, signal) =>
							(
								await runtime.subagent.complete({
									agentId,
									message,
									extraSystemPrompt: system,
									timeoutMs: signal ? 45_000 : 120_000,
									signal
								})
							).text
					: undefined,
				sessions: (agentId) => {
					const out: { sessionKey: string; sessionId?: string; updatedAt: number }[] = [];
					try {
						for (const { sessionKey, entry } of runtime.agent.session.listSessionEntries({
							agentId
						}))
							out.push({
								sessionKey,
								sessionId: entry?.sessionId,
								updatedAt: entry?.updatedAt ?? 0
							});
					} catch (error) {
						log(`could not list sessions for ${agentId}: ${(error as Error).message}`);
					}
					return out.sort((a, b) => b.updatedAt - a.updatedAt);
				},
				read: async (agentId, sessionKey, sessionId) => {
					let id = sessionId;
					let chatType: unknown;
					// The transcript reader needs the session's current id; look it up when not given.
					try {
						for (const { sessionKey: key, entry } of runtime.agent.session.listSessionEntries({
							agentId
						}))
							if (key === sessionKey) {
								id ??= entry?.sessionId;
								if (id === entry?.sessionId) chatType = entry?.chatType;
								break;
							}
					} catch {
						/* fall through */
					}
					if (!id) throw new Error(`no session id for ${sessionKey}`);
					const out: any = await transcripts.readVisibleSessionTranscriptMessageEntries({
						agentId,
						sessionKey,
						sessionId: id
					});
					const list: any[] = Array.isArray(out) ? out : (out?.entries ?? []);
					return list
						.map((e): Msg | null => {
							const role = e?.message?.role ?? e?.role;
							if (role !== 'user' && role !== 'assistant') return null;
							const rawAt = e.createdAt ?? e.message?.timestamp;
							const at =
								typeof rawAt === 'number' ? new Date(rawAt).toISOString() : String(rawAt ?? '');
							return {
								source: historical(agentId, sessionKey, id!, chatType, e, at),
								seq: Number(e.seq ?? 0),
								role,
								text: textOf(e?.message?.content ?? e?.content),
								at
							};
						})
						.filter((m): m is Msg => !!m);
				},
				agents,
				names: (agentId, sessionKey) => {
					const cfg = (api as { config?: any }).config;
					const a =
						(cfg?.agents?.list ?? []).find((x: any) => x?.id === agentId) ??
						cfg?.agents?.entries?.[agentId];
					const agent: string =
						a?.identity?.name ?? a?.name ?? agentId.charAt(0).toUpperCase() + agentId.slice(1);
					let person: string | null = null;
					try {
						for (const { sessionKey: key, entry } of runtime.agent.session.listSessionEntries({
							agentId
						}))
							if (key === sessionKey) {
								const actor = entry?.createdActor ?? entry?.owner?.actor;
								if (actor?.type === 'human') {
									const project = transcripts.createSessionCatalogSourceActorProjector?.({
										pluginId: PLUGIN_ID,
										sourceDomain: PLUGIN_ID,
										actors: [actor]
									});
									person = project?.(actor)?.label ?? actor.label ?? null;
								}
								break;
							}
					} catch {
						/* unknown: the writer names nobody */
					}
					return { agent, person };
				},
				log,
				logDecision,
				changed
			});
			return clerk;
		};

		// The service owns the clerk's background work (spec §3.1, §8).
		let schedule: ((id: string, delayMs: number, run: () => Promise<unknown>) => void) | null =
			null;
		let lifecycle = new AbortController();
		let serviceSignal = lifecycle.signal;
		const timers = new Map<string, ReturnType<typeof setTimeout>>();
		const later = (id: string, delayMs: number, run: () => Promise<unknown>) => {
			if (schedule) return schedule(id, delayMs, run);
			clearTimeout(timers.get(id));
			const timer = setTimeout(() => {
				timers.delete(id);
				run().catch((e) => log(`${id} failed: ${(e as Error).message}`));
			}, delayMs);
			// Background bookkeeping never keeps the Gateway process alive on its own.
			timer.unref?.();
			timers.set(id, timer);
		};

		api.registerService({
			id: PLUGIN_ID,
			apiVersion: 2,
			start(ctx: any) {
				const work = startWork(ctx.stateDir);
				if (lifecycle.signal.aborted) lifecycle = new AbortController();
				serviceSignal = ctx.scheduler?.signal
					? AbortSignal.any([lifecycle.signal, ctx.scheduler.signal])
					: lifecycle.signal;
				if (ctx.scheduler?.schedule)
					schedule = (id, delayMs, run) =>
						void ctx.scheduler.schedule({
							id,
							delayMs,
							run: () => run().catch((e: Error) => log(`${id} failed: ${e.message}`))
						});
				// First start of 2.0: catch up on the last 14 days, whether or not anyone opens the page.
				const catchup = work.meta('catchup');
				if (!catchup || !JSON.parse(catchup).done)
					later('catch-up', 20_000, async () => {
						log('catch-up started');
						await getClerk()?.catchUp(14, 30, ctx.scheduler?.signal);
						log('catch-up finished');
					});
				// Sessions left marked for the writer (a restart, a failed pass) are picked up soon after start.
				later('sweep-marked', 90_000, async () => {
					const c = getClerk();
					if (!c) return;
					for (const m of c.marked()) await c.writerPass(m.agentId, m.session);
				});
				// Hourly: the nightly sweep runs once a day, at night.
				later('nightly-check', 60 * 60 * 1000, async function check() {
					const w = maybe();
					const hour = new Date().getHours();
					const last = w?.meta('nightly_at');
					if (
						w &&
						hour >= 2 &&
						hour < 5 &&
						(!last || Date.now() - Date.parse(last) > 20 * 3600 * 1000)
					) {
						w.setMeta('nightly_at', w.now());
						await getClerk()?.nightly(ctx.scheduler?.signal);
					}
					later('nightly-check', 60 * 60 * 1000, check);
				});
			},
			stop() {
				lifecycle.abort();
				schedule = null;
				inputs.clear();
				runs.clear();
				for (const t of timers.values()) clearTimeout(t);
				timers.clear();
			}
		} as any);

		// Some hosts supply the prepared message only to the synchronous write
		// hook. Join it to the *same* admission, never to the latest chat entry.
		// Do not change the write, persist a buffer, or grant access here.
		const inputs = new Map<string, UserInput>();
		api.on('before_message_write', (event, ctx) => {
			const input = privateInput(event.message);
			const agent = ctx.agentId ?? event.agentId;
			const session = ctx.sessionKey ?? event.sessionKey;
			if (!input || input.text.length > 2000 || !agent || !session) return;
			inputs.set(scopeKey(agent, session, input.id), input);
			if (inputs.size > 500) inputs.delete(inputs.keys().next().value!);
		});

		// Keep only normalized receipts, never a tool result or a live hook grant.
		// A receipt can arrive before the matching user message is visible. Drain
		// once when admitted, or at end for the session clerk alone if unverified.
		const reconcile = (state: RunState) => {
			const source = state.source;
			if (!source && !state.done) return;
			for (const { outcome, callId, sessionId, requester } of state.pending.splice(0)) {
				if (sessionId && sessionId !== state.sessionId) continue;
				if (source && !sameDeliveryRequester(source, requester)) continue;
				if (callId) {
					// A later failure must not be hidden by a preliminary status.
					const key = JSON.stringify([callId, outcome.delivery]);
					if (state.receiptIds.has(key)) continue;
					state.receiptIds.add(key);
				}
				state.outcomes.push(outcome);
				if (!source) continue;
				const saved = maybe()?.goals.delivery(source, state.goal, outcome);
				if (saved) {
					state.goal = saved.id;
					changed();
				}
			}
		};

		// Capture before generation: a failed run or missing assistant message cannot erase a correction.
		const captureTurn = (
			event: { currentUserMessage?: string; currentUserMessageId?: string; messages?: unknown[] },
			ctx: Hook
		) => {
			if (!ctx.runId || !ctx.sessionKey || !ctx.agentId || ctx.trigger !== 'user') return;
			const state = runState(ctx.runId, ctx);
			if (!state || state.done) return;
			state.sessionId ??= ctx.sessionId;
			const key = scopeKey(
				ctx.agentId,
				ctx.sessionKey,
				event.currentUserMessageId ?? ctx.runId + ':user'
			);
			const input = currentInput(event, ctx, inputs.get(key));
			const work = maybe();
			if (!work) return;
			const source = input && admitted(input.ctx, input.id, input.at ?? work.now());
			if (!source) {
				if (
					ctx.trigger === 'user' &&
					(!ctx.inputProvenance || ctx.inputProvenance.kind === 'external_user')
				)
					work.setMeta(
						'goal_coverage',
						'Partial coverage: the host could not verify every speaker and audience.'
					);
				return;
			}
			const message = input.text;
			if (message.length > 2000) {
				work.setMeta(
					'goal_coverage',
					'Some messages exceeded the capture limit. Review the source before continuing.'
				);
				return {
					appendContext:
						'Fredbot Work: input exceeded capture limits. Check the current request and restrictions directly; do not assume prior approval.'
				};
			}
			if (
				state.source &&
				(state.source.message !== source.message ||
					state.source.session !== source.session ||
					state.source.owner !== source.owner ||
					state.source.audience !== source.audience ||
					state.source.agent !== source.agent ||
					state.source.sessionId !== source.sessionId ||
					state.request !== message)
			)
				return;
			const capture = work.goals.capture(source, message, true);
			if (capture.changed) changed();
			if (!source.verified) return;
			if (!state.source && !capture.replayed) {
				state.request = message;
				state.source = source;
				state.goal = capture.id;
				state.ticket = capture.ticket;
				reconcile(state);
			}
			if (!capture.replayed) getClerk()?.checkAnswers(source, message);
			const appendContext = work.goals.context(source, message, capture.id, capture.ambiguous);
			if (appendContext) return { appendContext };
		};
		api.on('before_prompt_build', captureTurn);

		// What the turn left outside the chat (spec §3.2). Raw tool calls are not kept.
		api.on('after_tool_call', (event, ctx) => {
			if (event.toolCallId && ctx.toolCallId && event.toolCallId !== ctx.toolCallId) return;
			const state = runState(event.runId ?? ctx.runId, ctx);
			if (!state || state.done) return;
			const e = event as typeof event & {
				toolKind?: string;
				toolInputKind?: string;
				result?: unknown;
			};
			const c = ctx as { toolKind?: string; toolInputKind?: string };
			const kind =
				e.toolKind ??
				c.toolKind ??
				(e.toolInputKind || c.toolInputKind ? 'code_mode_exec' : undefined);
			const o = outcome(event.toolName, (event.params ?? {}) as Record<string, unknown>, {
				error: event.error,
				toolKind: kind,
				result: e.result
			});
			if (!o) return;
			if (!o.delivery) {
				state.outcomes.push(o);
				return;
			}
			const requester = ctx.requester;
			state.pending.push({
				outcome: o,
				callId: event.toolCallId ?? ctx.toolCallId,
				sessionId: ctx.sessionId,
				requester: requester && {
					channel: requester.channel,
					accountId: requester.accountId,
					senderId: requester.senderId,
					senderIsOwner: requester.senderIsOwner
				}
			});
			reconcile(state);
		});

		// End of a turn: hand it to the clerk on the service's scheduler (no model calls in the hook),
		// and arm the session's idle timer for the writer.
		api.on('agent_end', (event, ctx) => {
			const runId = event.runId ?? ctx?.runId;
			if (!runId || !ctx?.agentId || !ctx.sessionKey) return;
			const state = runState(runId, ctx);
			if (!state || state.done) return;
			state.sessionId ??= ctx.sessionId;
			if (!state.source) captureTurn(event, { ...ctx, runId });
			state.done = true;
			reconcile(state);
			inputs.delete(
				scopeKey(ctx.agentId, ctx.sessionKey, state.source?.message ?? runId + ':user')
			);
			const messages = (event.messages ?? []) as { role?: string; content?: unknown }[];
			const lastRequest = messages.map((m) => m.role).lastIndexOf('user');
			const reply =
				messages
					.slice(lastRequest + 1)
					.reverse()
					.map((m) => (m.role === 'assistant' ? textOf(m.content) : ''))
					.find((t) => t.trim()) ?? '';
			const agentId = ctx.agentId;
			const session = ctx.sessionKey;
			const turn = {
				agentId,
				session,
				run: runId,
				request: state.request,
				source: state.source,
				reply,
				outcomes: state.outcomes
			};
			const { source, request, ticket } = state;
			const audience = (ctx as Hook).memoryAudience;
			if (
				source &&
				(source.agent !== 'agent:' + agentId ||
					source.session !== session ||
					(ctx.sessionId && ctx.sessionId !== source.sessionId) ||
					(ctx.inputProvenance && ctx.inputProvenance.kind !== 'external_user') ||
					(audience &&
						(audience.agentId !== agentId ||
							(source.audience === 'owner-private' && audience.kind !== source.audience))) ||
					(ctx.senderId &&
						source.owner.startsWith('person:') &&
						source.owner !== 'person:' + ctx.senderId))
			)
				return;
			if (source && request && ticket && process.env.FREDBOT_WORK_DISCOVERY !== 'off') {
				const signal = serviceSignal;
				// Hook capabilities expire with the run. Recheck the original session
				// incarnation at asynchronous boundaries rather than retaining a grant.
				const stillCurrent = () => {
					const sessions = runtime?.agent?.session;
					if (!sessions?.listSessionEntries) return true;
					if (!source.sessionId) return false;
					return sessions
						.listSessionEntries({ agentId, sessionKeys: [session], readOnly: true })
						.some(
							({ sessionKey, entry }: any) =>
								sessionKey === session &&
								entry?.sessionId === source.sessionId &&
								entry.chatType === 'direct' &&
								!entry.incognito
						);
				};
				later('discovery:' + turn.run, 0, async () =>
					getClerk()?.discoverTurn(agentId, session, source, request, ticket, signal, stillCurrent)
				);
			}
			if (!event.success || !reply) {
				if (state.outcomes.length) getClerk()?.noteOutcomes(session, state.outcomes);
				return;
			}
			later(`turn:${turn.run}`, 0, async () => getClerk()?.judgeTurn(turn));
			later(`idle:${session}`, IDLE_MS, async () => getClerk()?.writerPass(agentId, session));
		});

		// A subagent's session is its own; nothing to link (the clerk reads every session).
		api.on('before_compaction', (_event, ctx) => {
			const c = ctx as { agentId?: string; sessionKey?: string };
			if (c.agentId && c.sessionKey) {
				const agentId = c.agentId;
				const session = c.sessionKey;
				later(`compact:${session}`, 0, async () => getClerk()?.writerPass(agentId, session));
			}
		});
		api.on('session_end', (_event, ctx) => {
			const c = ctx as { agentId?: string; sessionKey?: string };
			if (c.agentId && c.sessionKey) {
				const agentId = c.agentId;
				const session = c.sessionKey;
				later(`end:${session}`, 0, async () => getClerk()?.writerPass(agentId, session));
			}
		});

		const commit = (w: Work, envelope: Envelope, actor: Actor) => {
			const outcome = w.do(envelope, actor);
			if (outcome.outcome !== 'rejected' && outcome.outcome !== 'noop') changed();
			return outcome;
		};
		const ready = (): Work => currentWork();
		const sourceFor = (context: FeatureInvocationContext) => {
			if (context.source !== 'tool') return;
			const run = (context.tool as { runId?: string }).runId;
			const matches = [...runs.values()].filter(
				(r) =>
					(!run || run === r.runId) && !r.done && r.source && sameToolScope(r.source, context.tool)
			);
			return matches.length === 1 ? matches[0].source : undefined;
		};

		return {
			goal(input, context) {
				const actor = actorFor(context);
				const i = input as GoalChange;
				if (i.action === 'create' && !agents().some((id) => 'agent:' + id === i.agent))
					return invalid('Choose a configured agent.');
				const r = ready().goals.change(actor, i, sourceFor(context));
				if (r.outcome === 'committed') changed();
				return r;
			},
			read(input, context) {
				const actor = actorFor(context);
				const w = ready();
				const i = input as any;
				const source = actor.kind === 'human' ? undefined : sourceFor(context);
				const person =
					actor.kind === 'human'
						? actor.id
						: source?.verified && source.audience === 'owner-private'
							? source.owner
							: !source &&
								  context.source === 'tool' &&
								  !context.tool.requesterSenderId &&
								  !(context.tool as { requesterProfile?: unknown }).requesterProfile &&
								  !(context.tool as { memoryAudience?: unknown }).memoryAudience
								? w.owner
								: actor.id;
				switch (i.view) {
					case 'goals':
					case 'home': {
						const scope = actor.kind === 'human' ? actor.id : sourceFor(context);
						const board = scope ? w.goals.list(scope) : { goals: [], suggestions: [], past: [] };
						const coverage =
							w.meta('goal_coverage') ??
							(scope ? null : 'Scope unavailable. No private outcomes shown.');
						if (i.view === 'goals') return { ...board, coverage };
						return {
							...w.views.home(person, i.since ?? null),
							...board,
							coverage,
							agents: agents(),
							owner: actor.id
						};
					}
					case 'project': {
						if (!i.id) return { error: 'id_required' };
						const project = w.views.project(i.id, person);
						if (!project) return { error: 'not_found' };
						// Never attach a private outcome to a shared project record.
						const scope = actor.kind === 'human' ? actor.id : sourceFor(context);
						return {
							...project,
							linkedGoals: scope
								? w.goals.list(scope).goals.filter((g) => g.project_id === i.id)
								: []
						};
					}
					case 'task':
					case 'job':
						return i.id
							? ((w.views as any)[i.view](i.id, person) ?? { error: 'not_found' })
							: { error: 'id_required' };
					case 'search':
						return { results: i.text ? w.views.search(i.text) : [] };
					case 'get':
						return i.id
							? (w.views.get(i.id, person) ?? { error: 'not_found' })
							: { error: 'id_required' };
					case 'needs_you':
						return w.views.needsYou(person);
					case 'help':
						return i.command
							? (w.help(i.command) ?? { error: 'unknown_command' })
							: { commands: w.catalog() };
				}
				return { error: 'unknown_view' };
			},
			do(input, context) {
				const w = ready();
				return commit(w, envelopeFor(input as any, context), actorFor(context));
			},
			plan(input, context) {
				const w = ready();
				const i = input as any;
				if (!!i.project === !!i.new_project)
					return invalid('Give project (an existing Project id) or new_project, not both');
				const plan = { milestones: i.milestones, tasks: i.tasks };
				const actor = actorFor(context);
				const r = commit(
					w,
					envelopeFor(
						i.project
							? { command: 'plan_project', id: i.project, input: plan }
							: { command: 'create_project', input: { ...i.new_project, ...plan } },
						context
					),
					actor
				);
				if (
					r.outcome !== 'rejected' &&
					'id' in r &&
					r.id &&
					context.source === 'tool' &&
					context.tool.sessionKey
				)
					w.linkSession(r.id, 'project', context.tool.sessionKey);
				return r;
			},
			task(input, context) {
				const w = ready();
				const actor = actorFor(context);
				const i = input as any;
				const session = context.source === 'tool' ? context.tool.sessionKey : undefined;
				const on = (command: string, body: Record<string, unknown>) =>
					commit(w, envelopeFor({ command, id: i.id, input: body }, context), actor);
				switch (i.action) {
					case 'create': {
						const fields: Record<string, unknown> = {};
						for (const k of [
							'title',
							'description',
							'done_when',
							'project',
							'milestone',
							'job',
							'depends_on',
							'plan'
						])
							if (i[k] !== undefined) fields[k] = i[k];
						const created = commit(
							w,
							envelopeFor({ command: 'create_task', input: fields }, context),
							actor
						);
						if (!('id' in created) || !created.id) return created;
						if (session) w.linkSession(created.id, 'task', session);
						if (!i.start) return created;
						const started = commit(
							w,
							envelopeFor(
								{ command: 'start', id: created.id, input: { claim: true } },
								context,
								':start'
							),
							actor
						);
						return { ...created, started: started.outcome };
					}
					case 'start': {
						const r = on('start', { claim: true });
						if (r.outcome !== 'rejected' && session && i.id) w.linkSession(i.id, 'task', session);
						return r;
					}
					case 'wait':
						if (!i.waiting_on) return invalid('wait: say who or what it waits on (waiting_on)');
						return on('wait', {
							waiting_for: i.waiting_for,
							waiting_on: waitingOn(w, i.waiting_on),
							resume_when: i.resume_when,
							...(i.follow_up_at ? { follow_up_at: i.follow_up_at } : {})
						});
					case 'resume':
						return on('resume', {});
					case 'complete':
						return on('complete', {
							content: i.result,
							...(i.evidence?.length ? { sources: i.evidence } : {})
						});
					case 'abandon':
						return on('abandon', { reason: i.reason ?? 'No longer needed' });
				}
				return invalid('Unknown action');
			},
			job(input, context) {
				const w = ready();
				const actor = actorFor(context);
				const i = input as any;
				const session = context.source === 'tool' ? context.tool.sessionKey : undefined;
				const on = (command: string, body: Record<string, unknown>) =>
					commit(w, envelopeFor({ command, id: i.id, input: body }, context), actor);
				switch (i.action) {
					case 'create': {
						const r = commit(
							w,
							envelopeFor(
								{
									command: 'create_job',
									input: {
										title: i.title,
										instructions: i.instructions,
										...(i.automations ? { automations: i.automations } : {})
									}
								},
								context
							),
							actor
						);
						if ('id' in r && r.id && session) w.linkSession(r.id, 'job', session);
						return r;
					}
					case 'edit':
						return on('edit_job', {
							...(i.title ? { title: i.title } : {}),
							...(i.instructions ? { instructions: i.instructions } : {}),
							...(i.reason ? { reason: i.reason } : {})
						});
					case 'pause':
					case 'resume':
					case 'retire':
						return on(`${i.action}_job`, i.reason ? { reason: i.reason } : {});
					case 'link_automation':
						if (!i.automation) return invalid('link_automation: give automation {id, name?}');
						return on('link_automation', i.automation);
					case 'unlink_automation':
						if (!i.automation) return invalid('unlink_automation: give automation {id}');
						return on('unlink_automation', { id: i.automation.id });
				}
				return invalid('Unknown action');
			},
			ask(input, context) {
				const w = ready();
				const actor = actorFor(context);
				const i = input as any;
				const holds: string[] = i.holds ?? [];
				const targets = targetsFor(w, [...new Set([...(i.about ?? []), ...holds])]);
				if ('error' in targets) return invalid(targets.error);
				for (const id of holds)
					if (w.kindOf(id) !== 'task') return invalid(`holds: ${id} is not a Task`);
				const caller = sourceFor(context);
				const to: string[] = i.to?.length
					? i.to
					: [caller?.owner.startsWith('person:') ? caller.owner : w.owner];
				const about = targets.list.length ? { targets: targets.list } : {};
				const session = context.source === 'tool' ? context.tool.sessionKey : undefined;
				const asks =
					i.kind === 'question'
						? (
								i.questions ?? [{ prompt: i.prompt, impact: i.impact, hypothesis: i.hypothesis }]
							).map((q: any) => ({
								command: 'raise_question',
								input: {
									prompt: q.prompt,
									impact: q.impact,
									answerable_by: to,
									...(q.hypothesis ? { hypothesis: q.hypothesis } : {}),
									...(session ? { session } : {}),
									...about
								}
							}))
						: [
								{
									command: 'raise_decision',
									input: {
										prompt: i.prompt,
										options: i.options,
										recommendation: i.recommendation,
										deciders: to,
										consequence_of_no_decision: i.consequence_of_no_decision,
										...(session ? { session } : {}),
										...about
									}
								}
							];
				const raised: { id: string; prompt: string }[] = [];
				for (const [n, a] of asks.entries()) {
					const r = commit(w, envelopeFor(a, context, n ? `:${n}` : ''), actor);
					if (r.outcome === 'rejected')
						return raised.length ? { ...r, raised_before_rejection: raised } : r;
					raised.push({ id: (r as { id: string }).id, prompt: a.input.prompt });
				}
				const who = to[0];
				for (const id of holds)
					commit(
						w,
						envelopeFor(
							{
								command: 'wait',
								id,
								input: {
									waiting_for:
										raised.length === 1
											? `${i.kind === 'question' ? 'Answer' : 'Decision'}: ${raised[0].prompt}`
											: `Answers: ${raised.map((x) => x.prompt).join(' · ')}`,
									waiting_on: { kind: who.startsWith('agent:') ? 'agent' : 'person', ref: who },
									resume_when: i.kind === 'question' ? 'Answered' : 'Decided'
								}
							},
							context,
							`:hold:${id}`
						),
						actor
					);
				return {
					outcome: 'committed',
					...(raised.length === 1 ? { id: raised[0].id } : {}),
					[i.kind === 'question' ? 'questions' : 'decision']:
						i.kind === 'question' ? raised.map((x) => x.id) : raised[0].id
				};
			},
			finding(input, context) {
				const w = ready();
				const i = input as any;
				const targets = targetsFor(w, i.about);
				if ('error' in targets) return invalid(targets.error);
				return commit(
					w,
					envelopeFor(
						{
							command: 'record_finding',
							input: {
								conclusion: i.conclusion,
								confidence: i.confidence,
								sources: i.evidence,
								...(targets.list.length ? { targets: targets.list } : {})
							}
						},
						context
					),
					actorFor(context)
				);
			}
		};
	}
});

// Older supported SDKs lack isToolAvailable. Alias the SDK's validated factory rather
// than duplicating a feature (and its services, hooks or session actions).
const metadata = getToolPluginMetadata(feature)!;
metadata.configSchema = {
	type: 'object',
	additionalProperties: false,
	properties: {
		legacyTools: {
			type: 'boolean',
			description:
				'Enable previous tool names during the compatibility release. Defaults to existing legacy stores only.'
		}
	}
};
Object.defineProperty(feature, 'configSchema', { value: { jsonSchema: metadata.configSchema } });
for (const tool of [...metadata.tools]) {
	const name = legacyTools[tool.name];
	if (name) metadata.tools.push({ ...tool, name });
}
const register = feature.register;
feature.register = (api) => {
	const registerTool: typeof api.registerTool = (factory, options) => {
		api.registerTool(factory, options);
		const name = options?.name && legacyTools[options.name];
		if (!name || typeof factory !== 'function') return;
		api.registerTool(
			(ctx) => {
				if (!(api.pluginConfig?.legacyTools ?? upgraded())) return null;
				const tool = factory(ctx);
				return tool && !Array.isArray(tool) ? { ...tool, name } : null;
			},
			{ ...options, name }
		);
	};
	return register(Object.create(api, { registerTool: { value: registerTool } }));
};
export default feature;
