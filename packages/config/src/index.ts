import path from 'node:path';
import { defineFeaturePlugin } from 'openclaw/plugin-sdk/feature-plugin';
import { contract } from './contract.js';
import { PLUGIN_ID } from './identity.js';
import { renderPromptForContext, type HookContext } from './prompt.js';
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

const plugin = defineFeaturePlugin({
	contract,
	name: 'Fredbot Config',
	description: 'Choose which Gateway agents use the Fredbot v1 system prompt.',
	setup(api) {
		let store: SwitchStore | undefined;
		const ready = () => {
			if (!store) throw new Error('Fredbot Config is starting. Try again shortly.');
			return store;
		};

		api.registerService({
			id: PLUGIN_ID,
			start(ctx) {
				store = new SwitchStore(path.join(ctx.stateDir, PLUGIN_ID));
			},
			stop() {
				store = undefined;
			}
		});

		api.on('before_prompt_build', (_event, ctx) => {
			if (!store || !ctx.agentId || !store.isEnabled(ctx.agentId)) return;
			try {
				const cfg = (api.pluginConfig ?? {}) as { maxFileChars?: unknown };
				const maxFileChars =
					typeof cfg.maxFileChars === 'number' &&
					Number.isFinite(cfg.maxFileChars) &&
					cfg.maxFileChars > 0
						? cfg.maxFileChars
						: undefined;
				const defaults = (api.config as { agents?: { defaults?: { userTimezone?: unknown } } })
					?.agents?.defaults;
				const timeZone =
					typeof defaults?.userTimezone === 'string' && defaults.userTimezone
						? defaults.userTimezone
						: undefined;
				const rendered = renderPromptForContext(ctx as unknown as HookContext, {
					maxFileChars,
					timeZone
				});
				return {
					systemPrompt: rendered.systemPrompt,
					prependContext: rendered.prependContext
				};
			} catch (error) {
				api.logger?.warn?.(
					`Fredbot Config prompt failed; OpenClaw's stock prompt applies: ${String(error)}`
				);
				return;
			}
		});

		return {
			overview() {
				return { switches: ready().snapshot() };
			},
			set(input: { agent_id: string; enabled: boolean }) {
				const s = ready();
				s.set(input.agent_id, input.enabled);
				return { agent_id: input.agent_id, enabled: input.enabled };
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
