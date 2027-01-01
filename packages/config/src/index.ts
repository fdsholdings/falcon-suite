import path from 'node:path';
import { defineFeaturePlugin } from 'openclaw/plugin-sdk/feature-plugin';
import { BehaviorEditor, checkAgent } from './editor.js';
import { DEFAULT_MAX_FILE_CHARS } from './loop/workspace.js';
import { providerGuidance, providerReport } from './provider.js';
import { contract } from './contract.js';
import { PLUGIN_ID } from './identity.js';
import { renderPromptForContext, type HookContext } from './prompt.js';
import { isFredbotEligibleTurn } from './eligibility.js';
import { buildAppendContext } from './loop/append-context.js';
import { SwitchStore } from './store.js';

const configJsonSchema = {
	type: 'object' as const,
	additionalProperties: false,
	properties: {
		maxFileChars: {
			type: 'integer' as const,
			minimum: 100,
			maximum: 1_000_000,
			description:
				'Per-file character limit for workspace files in the Fredbot prompt. Default 20000.'
		}
	}
};

const configSchema = {
	jsonSchema: configJsonSchema,
	safeParse(value: unknown) {
		if (value === undefined) return { success: true as const, data: undefined };
		if (!value || typeof value !== 'object' || Array.isArray(value))
			return {
				success: false as const,
				error: { issues: [{ path: [], message: 'expected config object' }] }
			};
		const object = value as Record<string, unknown>;
		for (const key of Object.keys(object)) {
			if (key !== 'maxFileChars')
				return {
					success: false as const,
					error: { issues: [{ path: [key], message: `unknown config key: ${key}` }] }
				};
		}
		const limit = object.maxFileChars;
		if (
			limit !== undefined &&
			(typeof limit !== 'number' || !Number.isInteger(limit) || limit < 100 || limit > 1_000_000)
		)
			return {
				success: false as const,
				error: {
					issues: [
						{
							path: ['maxFileChars'],
							message: 'must be an integer between 100 and 1000000'
						}
					]
				}
			};
		return { success: true as const, data: value };
	}
};

type RuntimeConfigApi = {
	current?: () => { agents?: { entries?: Record<string, { contextInjection?: unknown }> } };
	mutateConfigFile?: (input: {
		afterWrite: { mode: 'auto' };
		mutate: (draft: {
			agents?: { entries?: Record<string, { contextInjection?: unknown }> };
		}) => void;
	}) => Promise<unknown>;
};

/**
 * Fredbot Config owns per-agent OpenClaw contextInjection for the embedded
 * path. Record the prior explicit/inherited value on enable, set "never", and
 * restore on disable. Existing operator changes are left alone.
 */
function denied(config: unknown) {
	type Policy = {
		plugins?: { entries?: Record<string, { hooks?: { allowPromptModification?: boolean } }> };
	};
	return (
		(config as Policy | undefined)?.plugins?.entries?.[PLUGIN_ID]?.hooks
			?.allowPromptModification === false
	);
}

async function syncContextInjection(
	api: unknown,
	store: SwitchStore,
	agentId: string,
	enabled: boolean
): Promise<void> {
	const runtime = ((api as { runtime?: { config?: RuntimeConfigApi } }).runtime?.config ??
		undefined) as RuntimeConfigApi | undefined;
	if (enabled && (denied((api as { config?: unknown }).config) || denied(runtime?.current?.()))) {
		// Restore a previously enabled agent when the operator withdraws this hook.
		if (store.getContextInjectionPrior(agentId) !== undefined) {
			await syncContextInjection(api, store, agentId, false);
			store.set(agentId, false);
		}
		throw new Error('OpenClaw policy denies prompt modification. The prompt switch is off.');
	}
	if (!runtime?.current || typeof runtime.mutateConfigFile !== 'function') return;
	const cfg = runtime.current();
	const current = cfg?.agents?.entries?.[agentId]?.contextInjection;

	if (enabled) {
		if (store.getContextInjectionPrior(agentId) !== undefined) return;
		if (current === 'never') {
			store.setContextInjectionPrior(agentId, 'never');
			return;
		}
		const prior = typeof current === 'string' ? current : null;
		await runtime.mutateConfigFile({
			afterWrite: { mode: 'auto' },
			mutate(draft) {
				if (denied(draft)) throw new Error('OpenClaw policy denies prompt modification.');
				draft.agents ??= {};
				draft.agents.entries ??= {};
				draft.agents.entries[agentId] ??= {};
				draft.agents.entries[agentId].contextInjection = 'never';
			}
		});
		store.setContextInjectionPrior(agentId, prior);
		return;
	}

	const prior = store.getContextInjectionPrior(agentId);
	if (prior === undefined) return;
	if (prior === 'never') {
		store.setContextInjectionPrior(agentId, undefined);
		return;
	}
	await runtime.mutateConfigFile({
		afterWrite: { mode: 'auto' },
		mutate(draft) {
			const entry = draft.agents?.entries?.[agentId];
			// Restore only while Fredbot's override is still in place. If the
			// operator changed or removed it, keep their choice.
			if (!entry || entry.contextInjection !== 'never') return;
			if (prior === null) delete entry.contextInjection;
			else entry.contextInjection = prior;
		}
	});
	store.setContextInjectionPrior(agentId, undefined);
}

type RuntimeAgentProjectApi = {
	agent?: {
		resolveAgentWorkspaceDir?: (cfg: unknown, agentId: string) => unknown;
		session?: {
			getSessionEntryAsync?: (params: {
				agentId?: string;
				sessionKey?: string;
			}) => Promise<{ projectId?: unknown } | undefined>;
		};
	};
	config?: { current?: () => unknown };
};

async function resolveSessionProjectId(
	api: unknown,
	ctx: { agentId?: string; sessionKey?: string }
): Promise<string | undefined> {
	if (!ctx.agentId || !ctx.sessionKey) return undefined;
	const agent = (api as { runtime?: RuntimeAgentProjectApi }).runtime?.agent;
	const get = agent?.session?.getSessionEntryAsync;
	if (typeof get !== 'function') return undefined;
	try {
		const entry = await get({ agentId: ctx.agentId, sessionKey: ctx.sessionKey });
		return typeof entry?.projectId === 'string' && entry.projectId.trim()
			? entry.projectId.trim()
			: undefined;
	} catch {
		return undefined;
	}
}

function resolveAgentWorkspaceDir(api: unknown, agentId: string | undefined): string | undefined {
	if (!agentId) return undefined;
	const runtime = (api as { runtime?: RuntimeAgentProjectApi }).runtime;
	const resolve = runtime?.agent?.resolveAgentWorkspaceDir;
	if (typeof resolve !== 'function') return undefined;
	try {
		const cfg = runtime?.config?.current?.() ?? (api as { config?: unknown }).config;
		const dir = resolve(cfg, agentId);
		return typeof dir === 'string' && dir.trim() ? dir : undefined;
	} catch {
		return undefined;
	}
}

async function reconcileEnabled(api: unknown, store: SwitchStore): Promise<void> {
	for (const id of Object.keys(store.snapshot())) {
		try {
			await syncContextInjection(api, store, id, true);
		} catch (error) {
			((api as { logger?: { warn?: (message: string) => void } }).logger?.warn ?? (() => {}))(
				`Fredbot Config could not reconcile contextInjection for ${id}: ${String(error)}`
			);
		}
	}
}

const plugin = defineFeaturePlugin({
	contract,
	name: 'Fredbot Config',
	description:
		'Preview and manage agent behavior and workspace context for embedded OpenClaw turns.',
	setup(api) {
		let store: SwitchStore | undefined;
		let editor: BehaviorEditor | undefined;
		const configured = api.pluginConfig?.maxFileChars;
		const maxFileChars =
			typeof configured === 'number' && Number.isInteger(configured) && configured > 0
				? configured
				: DEFAULT_MAX_FILE_CHARS;
		const activeEditor = () => {
			if (!editor) throw new Error('Fredbot Config is starting. Try again shortly.');
			return editor;
		};
		const ready = () => {
			if (!store) throw new Error('Fredbot Config is starting. Try again shortly.');
			return store;
		};

		api.registerService({
			id: PLUGIN_ID,
			start(ctx) {
				store = new SwitchStore(path.join(ctx.stateDir, PLUGIN_ID));
				editor = new BehaviorEditor(store, maxFileChars);
				void reconcileEnabled(api, store);
			},
			stop() {
				store = undefined;
				editor = undefined;
			}
		});

		api.on('before_prompt_build', async (_event, ctx) => {
			if (!store || !ctx.agentId || !store.isEnabled(ctx.agentId)) return;
			try {
				// v1 supports the embedded OpenClaw path only.
				if (!isFredbotEligibleTurn(ctx as { agentHarnessId?: unknown; executionPath?: unknown }))
					return;
				const defaults = (api.config as { agents?: { defaults?: { userTimezone?: unknown } } })
					?.agents?.defaults;
				const timeZone =
					typeof defaults?.userTimezone === 'string' && defaults.userTimezone
						? defaults.userTimezone
						: undefined;
				const instance = store;
				const projectId = await resolveSessionProjectId(api, ctx);
				if (instance !== store || !store.isEnabled(ctx.agentId)) return;
				const { revision, current } = store.getBehavior(ctx.agentId);
				const agentWorkspaceDir = resolveAgentWorkspaceDir(api, ctx.agentId);
				const rendered = renderPromptForContext(
					{ ...(ctx as unknown as HookContext), projectId },
					{
						maxFileChars,
						timeZone,
						memory: store.getSettings(ctx.agentId).memory,
						behavior: current,
						agentWorkspaceDir
					}
				);
				editor?.observe(ctx.agentId, ctx.runId, revision, rendered.files);
				return {
					systemPrompt: rendered.systemPrompt,
					appendContext: rendered.appendContext
				};
			} catch (error) {
				if (store) editor?.observe(ctx.agentId, ctx.runId, store.getBehavior(ctx.agentId).revision);
				api.logger?.warn?.(
					`Fredbot Config prompt failed; OpenClaw's stock prompt applies: ${String(error)}`
				);
				return;
			}
		});

		api.on('llm_input', (event, ctx) => {
			if (ctx.agentId) editor?.confirm(ctx.agentId, event.runId, event.systemPrompt);
		});

		// OpenClaw's initial hook has no tool list. The authorized variant runs after
		// tool policy and can name the finalized tools for this turn. It can only add
		// turn context, not system prompt text, so the inventory travels with the
		// turn input. Older hosts without list() get no inventory.
		api.on(
			'before_prompt_build',
			(_event, ctx) => {
				if (!store || !ctx.agentId || !store.isEnabled(ctx.agentId)) return;
				if (!isFredbotEligibleTurn(ctx)) return;
				const authority = ctx.toolAuthority as
					| {
							list?: () => readonly string[];
							assertActive?: () => void;
					  }
					| undefined;
				let names: readonly string[] | undefined;
				try {
					names = authority?.list?.();
				} catch {
					return;
				}
				if (!names) return;
				const normalized = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
				const appendContext = [
					buildAppendContext({ toolNames: normalized }),
					providerGuidance(ctx, normalized, api.config)
				]
					.filter(Boolean)
					.join('\n\n');
				return appendContext ? { appendContext } : undefined;
			},
			{ requiresToolAuthority: 'after-prefilter' }
		);

		return {
			behavior(input, context) {
				checkAgent(context, input.agent_id);
				return activeEditor().state(input.agent_id);
			},
			async provider_status(input, context) {
				const client = checkAgent(context, input.agent_id);
				const result = await providerReport(api.config, input.agent_id, client);
				checkAgent(context, input.agent_id);
				return result;
			},
			preview_behavior(input, context) {
				const client = checkAgent(context, input.agent_id);
				return activeEditor().preview(
					input,
					resolveAgentWorkspaceDir(api, input.agent_id),
					client?.connId
				);
			},
			save_behavior(input, context) {
				const client = checkAgent(context, input.agent_id);
				return activeEditor().save(input, client?.connId);
			},
			overview(_input, context) {
				const s = ready();
				s.assertWritable();
				const switches = s.snapshot(),
					agents = s.settingsSnapshot();
				const client = context.source === 'session-action' ? context.action.client : undefined;
				client?.assertCurrent?.();
				for (const id of Object.keys(agents))
					if (client?.allowsAgent?.(id) === false) {
						delete agents[id];
						delete switches[id];
					}
				return { switches, agents };
			},
			async set(input, context) {
				checkAgent(context, input.agent_id);
				const s = ready();
				s.assertWritable();
				try {
					await syncContextInjection(api, s, input.agent_id, input.enabled);
				} catch (error) {
					throw new Error(
						`Could not update contextInjection for ${input.agent_id}: ${error instanceof Error ? error.message : String(error)}`
					);
				}
				s.set(input.agent_id, input.enabled);
				return {
					agent_id: input.agent_id,
					enabled: input.enabled,
					memory: s.getSettings(input.agent_id).memory
				};
			},
			set_memory(input, context) {
				checkAgent(context, input.agent_id);
				const s = ready();
				const settings = s.setMemory(input.agent_id, input.memory);
				return { agent_id: input.agent_id, ...settings };
			}
		};
	}
});

// The feature plugin builder derives its metadata from the entry config schema.
// Publish the schema on both the entry and its build metadata so the generated
// openclaw.plugin.json keeps the maxFileChars option.
const schema = { ...plugin.configSchema, ...configSchema };
Object.defineProperty(plugin, 'configSchema', {
	value: schema,
	configurable: true,
	enumerable: true
});
for (const symbol of Object.getOwnPropertySymbols(plugin)) {
	const metadata = (plugin as any)[symbol];
	if (metadata && typeof metadata === 'object' && metadata.id === PLUGIN_ID)
		metadata.configSchema = configJsonSchema;
}

export default plugin;
