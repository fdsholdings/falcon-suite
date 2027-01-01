import { createHmac, randomBytes } from 'node:crypto';
import type { FeatureInvocationContext } from 'openclaw/plugin-sdk/feature-plugin';
import {
	fieldNames,
	isBehavior,
	renderBehavior,
	type Behavior,
	type BehaviorState
} from './behavior.js';
import { renderPromptForContext, type FileReport } from './prompt.js';
import type { AgentSettings, SwitchStore } from './store.js';

export type Draft = { agent_id: string; revision: number; behavior: Behavior };
export type Preview = {
	preview: string;
	block: string;
	files: FileReport[];
	shared: FileReport[];
	background: FileReport[];
	limit: number;
	enabled: boolean;
};
type Observation = { revision: number; at: string };
type Turn = Observation & {
	status: 'rendered' | 'fallback' | 'unconfirmed' | 'applied';
	files: FileReport[];
};
export type EditorState = BehaviorState &
	AgentSettings & {
		last: Turn | null;
		applied: Observation | null;
		limit: number;
	};

export function checkAgent(context: FeatureInvocationContext, id: string) {
	if (context.source !== 'session-action') throw new Error('Use Config in the Control UI.');
	const client = context.action.client;
	if (context.action.agentId && context.action.agentId !== id)
		throw new Error('The selected agent changed. Reopen Config.');
	client?.assertCurrent?.();
	if (
		client?.allowsAgent?.(id) === false ||
		(client?.isSharedGateway?.() && !client.scopes.includes('operator.admin'))
	) {
		throw new Error('You cannot configure this agent.');
	}
	return client;
}

/** Observations belong to this service lifetime, not the settings file. Keep no
 * workspace text, requests, provider records, messages or session identifiers. */
export class BehaviorEditor {
	private readonly key = randomBytes(32);
	private readonly last = new Map<string, Turn>();
	private readonly applied = new Map<string, Observation>();
	private readonly runs = new Map<string, string>();

	constructor(
		private readonly store: SwitchStore,
		readonly limit: number
	) {}

	state(id: string): EditorState {
		this.store.assertWritable();
		return {
			...this.store.getSettings(id),
			...this.store.getBehavior(id),
			last: this.last.get(id) ?? null,
			applied: this.applied.get(id) ?? null,
			limit: this.limit
		};
	}

	observe(id: string, runId: string | undefined, revision: number, files?: FileReport[]) {
		if (runId && files) this.runs.set(id, runId);
		else this.runs.delete(id);
		this.last.set(id, {
			revision,
			status: files ? 'rendered' : 'fallback',
			files: files ?? [],
			at: new Date().toISOString()
		});
	}

	confirm(id: string, runId: string, systemPrompt?: string) {
		const turn = this.last.get(id);
		if (!turn || !runId || this.runs.get(id) !== runId) return;
		this.runs.delete(id);
		const { revision, current } = this.store.getBehavior(id);
		if (!systemPrompt || turn.revision !== revision || !this.store.isEnabled(id)) return;
		const block = renderBehavior(current);
		// A host may wrap the Config prompt or replace it. Confirm only the
		// observed run's actual block (or confirmed removal after a reset).
		if (
			!systemPrompt.includes('## Context Interpretation') ||
			(block ? !systemPrompt.includes(block) : systemPrompt.includes('## Agent behavior'))
		) {
			turn.status = 'unconfirmed';
			return;
		}
		turn.status = 'applied';
		this.applied.set(id, { revision, at: new Date().toISOString() });
	}

	// Bind the preview to the agent, editor, saved revision and switches. No
	// draft is written or cached. A restart invalidates outstanding previews.
	private token({ agent_id, revision, behavior }: Draft, connection?: string) {
		if (!isBehavior(behavior)) throw new Error('Invalid agent behavior.');
		const state = this.state(agent_id);
		if (state.revision !== revision)
			throw new Error('Settings changed. Reopen the editor and preview again.');
		return createHmac('sha256', this.key)
			.update(
				JSON.stringify([
					agent_id,
					connection,
					revision,
					state.enabled,
					state.memory,
					this.limit,
					behavior.role,
					...fieldNames.map((key) => behavior[key])
				])
			)
			.digest('hex');
	}

	preview(input: Draft, agentWorkspaceDir?: string, connection?: string): Preview {
		const preview = this.token(input, connection);
		const { enabled, memory } = this.store.getSettings(input.agent_id);
		const options = {
			agentWorkspaceDir,
			memory,
			behavior: input.behavior,
			maxFileChars: this.limit
		};
		const { behaviorBlock, files } = renderPromptForContext(
			{ agentId: input.agent_id, chatType: 'direct', memoryAudience: { kind: 'owner-private' } },
			options
		);
		const shared = renderPromptForContext(
			{ agentId: input.agent_id, chatType: 'group' },
			options
		).files;
		const background = renderPromptForContext(
			{ agentId: input.agent_id, trigger: 'cron' },
			options
		).files;
		return { preview, block: behaviorBlock, files, shared, background, limit: this.limit, enabled };
	}

	save(input: Draft & { preview: string }, connection?: string) {
		if (this.token(input, connection) !== input.preview)
			throw new Error('Preview these changes again before saving.');
		this.store.saveBehavior(input.agent_id, input.revision, input.behavior);
		return this.state(input.agent_id);
	}
}
