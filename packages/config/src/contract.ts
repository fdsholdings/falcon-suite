import { Type } from 'typebox';
import { defineFeatureContract } from 'openclaw/plugin-sdk/feature-contract';
import { PLUGIN_ID } from './identity.js';

const obj = <T extends Record<string, any>>(properties: T) =>
	Type.Object(properties, { additionalProperties: false });

const memoryPatch = obj({
	private: Type.Optional(Type.Boolean()),
	shared: Type.Optional(Type.Boolean()),
	background: Type.Optional(Type.Boolean())
});

export const contract = defineFeatureContract({
	pluginId: PLUGIN_ID,
	events: {},
	operations: {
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
				agent_id: Type.String({ minLength: 1, maxLength: 128 }),
				enabled: Type.Boolean()
			}),
			output: Type.Unknown()
		},
		set_memory: {
			kind: 'action',
			description: 'Change the workspace MEMORY.md switches for one Gateway agent.',
			input: obj({
				agent_id: Type.String({ minLength: 1, maxLength: 128 }),
				memory: memoryPatch
			}),
			output: Type.Unknown()
		}
	}
});
