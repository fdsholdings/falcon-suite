import { Type } from 'typebox';
import { defineFeatureContract } from 'openclaw/plugin-sdk/feature-contract';
import { PLUGIN_ID } from './identity.js';
export const contract = defineFeatureContract({
	pluginId: PLUGIN_ID,
	operations: {
		overview: {
			kind: 'query',
			description: 'Private outcomes, decisions and options',
			input: Type.Object({}, { additionalProperties: false }),
			output: Type.Unknown()
		},
		dismiss: {
			kind: 'action',
			description: 'Dismiss a suggestion without starting anything',
			input: Type.Object({ id: Type.String() }, { additionalProperties: false }),
			output: Type.Unknown()
		}
	},
	events: { changed: Type.Object({ at: Type.Number() }) }
});
