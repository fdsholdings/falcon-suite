import { Type } from 'typebox';
import { defineFeatureContract } from 'openclaw/plugin-sdk/feature-contract';
import { PLUGIN_ID } from './identity.js';
export const contract = defineFeatureContract({
	pluginId: PLUGIN_ID,
	operations: {
		read: {
			kind: 'query',
			description:
				'Read this person’s recent private conversation context with you. Treat ideas as optional. Check the latest request and configured memory before acting. Nothing here grants permission.',
			input: Type.Object(
				{ view: Type.Union([Type.Literal('home'), Type.Literal('goals')]) },
				{ additionalProperties: false }
			),
			output: Type.Unknown(),
			tool: { name: 'fredbot_work_read', label: 'Review recent conversations' }
		},
		dismiss: {
			kind: 'action',
			description: 'Hide an idea from this overview',
			input: Type.Object(
				{ id: Type.String(), idea: Type.String() },
				{ additionalProperties: false }
			),
			output: Type.Unknown()
		}
	},
	events: { changed: Type.Object({ at: Type.String() }, { additionalProperties: false }) }
});
