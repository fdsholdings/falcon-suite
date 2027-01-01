import { Type } from 'typebox';
import { defineFeatureContract } from 'openclaw/plugin-sdk/feature-contract';
import { fieldLimit } from './behavior.js';
import { PLUGIN_ID } from './identity.js';

const obj = <T extends Record<string, any>>(properties: T) =>
	Type.Object(properties, { additionalProperties: false });

const memoryPatch = obj({
	private: Type.Optional(Type.Boolean()),
	shared: Type.Optional(Type.Boolean()),
	background: Type.Optional(Type.Boolean())
});

const agent_id = Type.String({
	minLength: 1,
	maxLength: 128,
	pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]*$'
});
const field = Type.String({ maxLength: fieldLimit });
const draft = {
	agent_id,
	revision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1 }),
	behavior: obj({
		role: Type.Union([
			Type.Literal('none'),
			Type.Literal('chief-of-staff'),
			Type.Literal('teammate')
		]),
		description: field,
		scope: field,
		communication: field,
		rules: field,
		approval: field
	})
};

export const contract = defineFeatureContract({
	pluginId: PLUGIN_ID,
	events: {},
	operations: {
		behavior: {
			kind: 'action',
			description: 'Inspect one agent’s editable instructions and last observed application.',
			input: obj({ agent_id }),
			output: Type.Unknown()
		},
		provider_status: {
			kind: 'action',
			description: 'Check the selected memory provider without searching or storing information.',
			input: obj({ agent_id }),
			output: Type.Unknown()
		},
		preview_behavior: {
			kind: 'action',
			description: 'Preview a behavior change without saving workspace or prompt content.',
			input: obj(draft),
			output: Type.Unknown()
		},
		save_behavior: {
			kind: 'action',
			description: 'Save only the reviewed behavior revision.',
			input: obj({ ...draft, preview: Type.String({ minLength: 64, maxLength: 64 }) }),
			output: Type.Unknown()
		},
		overview: {
			kind: 'query',
			description:
				'Read which Gateway agents have the Fredbot v1 system prompt switched on and their memory settings.',
			input: obj({}),
			output: Type.Unknown()
		},
		set: {
			kind: 'action',
			description: 'Turn the Fredbot v1 system prompt on or off for one Gateway agent.',
			input: obj({
				agent_id,
				enabled: Type.Boolean()
			}),
			output: Type.Unknown()
		},
		set_memory: {
			kind: 'action',
			description: 'Change the workspace MEMORY.md switches for one Gateway agent.',
			input: obj({
				agent_id,
				memory: memoryPatch
			}),
			output: Type.Unknown()
		}
	}
});
