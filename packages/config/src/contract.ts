import { Type } from 'typebox';
import { defineFeatureContract } from 'openclaw/plugin-sdk/feature-contract';
import { PLUGIN_ID } from './identity.js';

const obj = <T extends Record<string, any>>(properties: T) =>
	Type.Object(properties, { additionalProperties: false });

export const contract = defineFeatureContract({
	pluginId: PLUGIN_ID,
	events: {},
	operations: {
		overview: {
			kind: 'query',
			description: 'Read which Gateway agents have the Fredbot v1 system prompt switched on.',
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
		}
	}
});
