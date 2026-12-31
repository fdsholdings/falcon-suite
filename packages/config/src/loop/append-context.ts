import { buildInteractionSection } from './system-prompt.js';
import { buildCurrentTimeLine, type CurrentTimeInput } from './time.js';
import { buildToolingContext } from './tools.js';

export type AppendContextInput = {
	currentTime?: CurrentTimeInput;
	toolNames?: readonly string[];
	interactionTools?: readonly string[];
};

/**
 * Renders the per-turn block appended after the user message. Sections appear
 * in this order: Current time line, Tooling inventory, Interaction usage.
 */
export function buildAppendContext(input: AppendContextInput = {}): string {
	const sections: string[] = [];
	if (input.currentTime) sections.push(buildCurrentTimeLine(input.currentTime));
	if (input.toolNames) {
		sections.push(buildToolingContext({ toolNames: input.toolNames }));
		sections.push(
			buildInteractionSection({
				interactionTools: input.interactionTools ?? input.toolNames
			})
		);
	} else if (input.interactionTools) {
		sections.push(buildInteractionSection({ interactionTools: input.interactionTools }));
	}
	return sections.filter(Boolean).join('\n\n');
}
