import { isIncognitoSessionKey } from 'openclaw/plugin-sdk/routing';
import { getToolPluginMetadata } from 'openclaw/plugin-sdk/tool-plugin';
import {
	defineFeaturePlugin,
	type FeatureInvocationContext
} from 'openclaw/plugin-sdk/feature-plugin';
import { contract } from './contract.js';
import { PLUGIN_ID } from './identity.js';
import {
	admitted,
	currentInput,
	privateInput,
	type Origin,
	type Hook,
	type UserInput
} from './plugin/scope.js';
import { currentHuman } from './plugin/identity.js';
import { Follow, type Mode } from './follow.js';

const text = (v: any) =>
	typeof v === 'string'
		? v
		: Array.isArray(v)
			? v
					.filter((p) => p?.type === 'text' && typeof p.text === 'string')
					.map((p) => p.text)
					.join('\n')
			: '';
function person(c: FeatureInvocationContext) {
	if (c.source !== 'session-action') throw Error('Sign in to open Work');
	const who = currentHuman();
	if (!who) throw Error('Work requires a verified operator');
	const client = c.action.client;
	client?.assertCurrent?.();
	return { owner: who.id, allows: (id: string) => client?.allowsAgent?.(id) !== false };
}
const plugin = defineFeaturePlugin({
	contract,
	name: 'Fredbot Work',
	description: 'Private follow-through on outcomes, omissions and opportunities.',
	setup(api, events) {
		const mode: Mode =
			api.pluginConfig?.mode === 'active'
				? 'active'
				: api.pluginConfig?.mode === 'shadow'
					? 'shadow'
					: 'off';
		let work: Follow | undefined, timer: ReturnType<typeof setInterval> | undefined;
		const runs = new Map<string, { source: Origin; request: string; rev: number }>();
		const writes = new Map<string, UserInput>();
		const key = (a: string, s: string, r: string) => JSON.stringify([a, s, r]);
		const changed = () => {
			try {
				events.emit('changed', { at: Date.now() });
			} catch {
				/* refresh on reopen */
			}
		};
		const background = (fn: () => Promise<void>) =>
			api.lifecycle.runInBackgroundContext?.(() =>
				fn().catch(() => api.logger.warn?.('Work review unavailable'))
			);
		api.registerService({
			id: PLUGIN_ID,
			apiVersion: 2,
			start(ctx: any) {
				if (mode === 'off') return;
				const service = (work = new Follow(ctx.stateDir, mode, api.runtime, changed));
				timer = setInterval(() => void background(() => service.tick()), 60000);
				timer.unref();
			},
			stop() {
				clearInterval(timer);
				work?.close();
				work = undefined;
				runs.clear();
				writes.clear();
			}
		} as any);
		api.on('before_message_write', (event, ctx) => {
			if (!work) return;
			const a = ctx.agentId ?? event.agentId,
				s = ctx.sessionKey ?? event.sessionKey;
			if (!a || !s || isIncognitoSessionKey(s)) return;
			const input = privateInput(event.message);
			if (input && input.text.length <= 12000) writes.set(key(a, s, input.id), input);
			if (writes.size > 100) writes.delete(writes.keys().next().value!);
		});
		function capture(
			event: { currentUserMessageId?: string; currentUserMessage?: string; messages?: unknown[] },
			ctx: Hook
		) {
			if (
				!work ||
				!ctx.runId ||
				!ctx.sessionKey ||
				!ctx.agentId ||
				!ctx.sessionId ||
				ctx.trigger !== 'user' ||
				isIncognitoSessionKey(ctx.sessionKey)
			)
				return;
			const run = key(ctx.agentId, ctx.sessionKey, ctx.runId);
			if (runs.has(run)) return;
			const id = key(
				ctx.agentId,
				ctx.sessionKey,
				event.currentUserMessageId ?? ctx.runId + ':user'
			);
			const input = currentInput(event, ctx, writes.get(id));
			writes.delete(id);
			if (!input || input.text.length > 12000) return;
			const source = admitted(input.ctx, input.id, input.at ?? new Date().toISOString());
			if (
				!source?.verified ||
				!source.owner.startsWith('person:') ||
				source.audience !== 'owner-private'
			)
				return;
			// Capture provisional history before the new request suspends automatic follow-up.
			const history = work.context(source);
			const rev = work.begin(source);
			if (!rev) return;
			runs.set(run, { source, rev, request: input.text });
			if (runs.size > 100) runs.delete(runs.keys().next().value!);
			const appendContext = history;
			if (appendContext) return { appendContext };
		}
		api.on('before_prompt_build', capture);
		api.on('agent_end', (event, ctx) => {
			const service = work,
				runId = event.runId ?? ctx.runId;
			if (
				!service ||
				!runId ||
				!ctx.agentId ||
				!ctx.sessionKey ||
				isIncognitoSessionKey(ctx.sessionKey)
			)
				return;
			const run = key(ctx.agentId, ctx.sessionKey, runId);
			if (!runs.has(run)) capture(event, { ...ctx, runId });
			const turn = runs.get(run);
			runs.delete(run);
			if (!turn) return;
			const { source, rev, request } = turn;
			const audience = (ctx as Hook).memoryAudience;
			if (
				(ctx.sessionId && ctx.sessionId !== source.sessionId) ||
				(ctx.senderId && 'person:' + ctx.senderId !== source.owner) ||
				(ctx.inputProvenance && ctx.inputProvenance.kind !== 'external_user') ||
				(audience && (audience.kind !== 'owner-private' || audience.agentId !== ctx.agentId))
			)
				return;
			const messages = event.messages as any[];
			const index = messages.map((m) => m.role).lastIndexOf('user');
			const bound = index >= 0 && messages[index]?.idempotencyKey === source.message;
			const tail = bound ? messages.slice(index + 1) : [];
			const reply = text(
				tail
					.slice()
					.reverse()
					.find((m) => m.role === 'assistant')?.content
			);
			const evidence = tail
				.filter(
					(m) =>
						(m.role === 'toolResult' || m.role === 'tool') &&
						!/vault|password|credential|secret|token/i.test(String(m.toolName ?? m.name ?? ''))
				)
				.map((m) => text(m.content).slice(0, 1400))
				.filter(Boolean)
				.slice(-1);
			const previous = bound
				? messages
						.slice(0, index)
						.filter((m) => m.role === 'user' || m.role === 'assistant')
						.slice(-4)
						.map((m) => ({ role: String(m.role), text: text(m.content).slice(-550) }))
				: [];
			const through = (ctx as any).completedTurn;
			void background(() =>
				service.finish(
					source,
					rev,
					{ request, reply, previous, evidence },
					event.success && bound && reply.length <= 6000 ? through : undefined
				)
			);
		});
		return {
			overview(_, c) {
				const { owner, allows } = person(c);
				return { mode, items: work?.view(owner, undefined, allows) ?? [] };
			},
			dismiss(input, c) {
				const { owner, allows } = person(c);
				return { ok: work?.dismiss(owner, input.id, allows) ?? false };
			}
		};
	}
});
const meta = getToolPluginMetadata(plugin)!;
meta.configSchema = {
	type: 'object',
	additionalProperties: false,
	properties: {
		mode: {
			type: 'string',
			enum: ['off', 'shadow', 'active'],
			default: 'off',
			description:
				'Off by default. Shadow sends eligible context to the decision provider. Active also permits paid, tool-free analysis and private chat notices.'
		}
	}
};
Object.defineProperty(plugin, 'configSchema', { value: { jsonSchema: meta.configSchema } });
export default plugin;
