import { isIncognitoSessionKey } from 'openclaw/plugin-sdk/routing';
import { getToolPluginMetadata } from 'openclaw/plugin-sdk/tool-plugin';
import {
	defineFeaturePlugin,
	type FeatureInvocationContext
} from 'openclaw/plugin-sdk/feature-plugin';
import { contract as base } from './contract.js';
import { PLUGIN_ID } from './identity.js';
import type { Work } from './stream.js';
import { currentWork, startWork } from './plugin/runtime.js';
import {
	admitted,
	sameToolScope,
	sameDeliveryRequester,
	currentInput,
	privateInput,
	type Origin,
	type DeliveryRequester,
	type UserInput,
	type Hook
} from './plugin/scope.js';
import { outcome, type TurnOutcome } from './plugin/outcomes.js';
import { currentHuman } from './plugin/identity.js';
import { review } from './plugin/reflect.js';
type Receipt = {
	outcome: TurnOutcome;
	callId?: string;
	sessionId?: string;
	requester?: DeliveryRequester;
};

type RunState = {
	runId: string;
	sessionId?: string;

	pending: Receipt[];
	receiptIds: Set<string>;
	request: string | null;
	source?: Origin;

	done: boolean;
};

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
	description: 'Private follow-through from conversations.',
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

		let life = new AbortController();
		api.registerService({
			id: PLUGIN_ID,
			apiVersion: 2,
			start(ctx: any) {
				startWork(ctx.stateDir);
				if (life.signal.aborted) life = new AbortController();
			},
			stop() {
				life.abort();
				runs.clear();
				inputs.clear();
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
			if (
				!input ||
				input.text.length > 12000 ||
				!agent ||
				!session ||
				isIncognitoSessionKey(session)
			)
				return;
			inputs.set(scopeKey(agent, session, input.id), input);
			if (inputs.size > 500) inputs.delete(inputs.keys().next().value!);
		});

		// Keep only normalized receipts, never a tool result or a live hook grant.
		// A receipt can arrive before the matching user message is visible. Drain
		// once when admitted, or at end when admission arrives late.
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

				if (!source) continue;

				maybe()?.receipt(source, outcome);
				changed();
			}
		};
		// Capture before generation: a failed run or missing assistant message cannot erase a correction.
		const captureTurn = (
			event: { currentUserMessage?: string; currentUserMessageId?: string; messages?: unknown[] },
			ctx: Hook
		) => {
			if (
				!ctx.runId ||
				!ctx.sessionKey ||
				isIncognitoSessionKey(ctx.sessionKey) ||
				!ctx.agentId ||
				ctx.trigger !== 'user'
			)
				return;
			const state = runState(ctx.runId, ctx);
			if (!state || state.done) return;
			state.sessionId ??= ctx.sessionId;
			const key = scopeKey(
				ctx.agentId,
				ctx.sessionKey,
				event.currentUserMessageId ?? ctx.runId + ':user'
			);
			const input = currentInput(event, ctx, inputs.get(key));

			if (!input) return;
			const work = maybe();
			if (!work) return;
			const message = input.text;
			const source = admitted(input.ctx, input.id, input.at ?? work.now());
			if (
				!source?.verified ||
				source.audience !== 'owner-private' ||
				!source.owner.startsWith('person:') ||
				!source.sessionId ||
				state.source
			)
				return;
			if (message.length > 12000)
				return {
					appendContext: 'Large input: review the latest constraints directly before acting.'
				};
			if (!work.capture(source, message)) return;
			state.source = source;
			state.request = message;
			reconcile(state);
			changed();
			const appendContext = work.context(source, message);
			if (appendContext) return { appendContext };
		};
		api.on('before_prompt_build', captureTurn);

		// What the turn left outside the chat. Raw tool calls are not kept.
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

			const { source, request } = state;
			if (!source || !request) return;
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

			const through = (ctx as any).completedTurn;
			const work = maybe();
			if (!work) return;
			const last = messages[lastRequest] as { idempotencyKey?: string } | undefined;
			const slice = last?.idempotencyKey === source.message ? messages.slice(lastRequest + 1) : [];
			const evidence = slice
				.filter((m) => m.role === 'toolResult' || m.role === 'tool')
				.map((m) => textOf(m.content));
			const signal = life.signal;
			const enabled =
				process.env.FREDBOT_WORK_DISCOVERY !== 'off' && api.pluginConfig?.review !== false;
			const run = () =>
				review({
					runtime,
					source,
					request,
					reply,
					evidence,
					work,
					through: event.success && enabled ? through : undefined,
					signal,
					changed,
					enabled
				}).catch(() => {
					if (!signal.aborted) {
						work.problem(source, 'Review unavailable');
						changed();
					}
				});
			const lifecycle = (api as any).lifecycle;
			if (lifecycle?.runInBackgroundContext) void lifecycle.runInBackgroundContext(run);
			else void run();
		});
		const sourceFor = (context: FeatureInvocationContext) => {
			if (context.source !== 'tool') return;
			const run = (context.tool as { runId?: string }).runId;
			const matches = [...runs.values()].filter(
				(r) =>
					(!run || run === r.runId) && !r.done && r.source && sameToolScope(r.source, context.tool)
			);
			return matches.length === 1 ? matches[0].source : undefined;
		};

		function person(context: FeatureInvocationContext) {
			if (context.source !== 'session-action') return;
			const user = currentHuman();
			if (user) return user.id;
			if (context.action.client?.scopes?.some((s) => s.startsWith('operator.')))
				return 'person:gateway-owner';
		}
		return {
			read(_input, context) {
				const source = sourceFor(context);
				const owner = source?.owner ?? person(context);
				return owner ? currentWork().view(owner, source?.agent) : { goals: [], suggestions: [] };
			},
			dismiss(input, context) {
				const owner = person(context);
				if (!owner) throw Error('Sign in to dismiss an idea');
				const ok = currentWork().dismiss(owner, input.id, input.idea);
				if (ok) changed();
				return { ok };
			}
		};
	}
});
const meta = getToolPluginMetadata(feature)!;
meta.configSchema = {
	type: 'object',
	additionalProperties: false,
	properties: {
		review: {
			type: 'boolean',
			description: 'Review eligible private chats with their model. May incur model charges.'
		}
	}
};
Object.defineProperty(feature, 'configSchema', { value: { jsonSchema: meta.configSchema } });
export default feature;
