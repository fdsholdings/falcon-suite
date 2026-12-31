import { AGENT_LOOP_VERSION } from '../identity.js';
import { buildPrependContext, type PrependContextInput } from './prepend.js';
import { buildSystemPrompt, type SystemPromptInput } from './system-prompt.js';
import { buildTools, buildToolGuidance, type ToolDefinition } from './tools.js';

export {
	buildInteraction,
	buildInteractionSection,
	drawInteractionBlock,
	buildSystemPrompt,
	INTERACTION_BLOCKS,
	STANDING_LINE
} from './system-prompt.js';
export { buildPrependContext } from './prepend.js';
export { renderWorkspaceFile, truncationMarker, DEFAULT_MAX_FILE_CHARS } from './workspace.js';
export {
	buildTools,
	buildToolGuidance,
	buildToolingContext,
	validateToolingProjection
} from './tools.js';
export type { ToolingProjectionV1, ToolingRoute } from './tools.js';
export type { SystemPromptInput } from './system-prompt.js';
export type { PrependContextInput } from './prepend.js';
export type { ToolDefinition } from './tools.js';

export type TurnSnapshotInput = SystemPromptInput & {
	prependContext?: PrependContextInput;
	admittedTools?: readonly ToolDefinition[];
};

export type LoopOutput = {
	systemPrompt: string;
	prependContext: string;
	tools: ToolDefinition[];
	toolGuidance: string;
	version: string;
};

/**
 * Convenience wrapper over the per-part builders. The version travels with the
 * output so a rendered prompt can be traced to the loop version that made it.
 */
export function buildTurnSnapshot(input: TurnSnapshotInput = {}): LoopOutput {
	const tools = buildTools({ admittedTools: input.admittedTools });
	const admittedIds = tools
		.map((tool) => (typeof tool.name === 'string' ? tool.name : ''))
		.filter(Boolean);
	const interactionTools =
		input.admittedTools !== undefined
			? input.interactionTools
				? admittedIds.filter((id) => input.interactionTools!.includes(id))
				: admittedIds
			: (input.interactionTools ?? admittedIds);
	return {
		systemPrompt: buildSystemPrompt({ ...input, interactionTools }),
		prependContext: input.prependContext ? buildPrependContext(input.prependContext) : '',
		tools,
		toolGuidance: buildToolGuidance({
			pluginGuidance: input.tooling?.pluginGuidance
		}),
		version: AGENT_LOOP_VERSION
	};
}
