export type ToolDefinition = {
	name?: string;
	[key: string]: unknown;
};

export type BuildToolsInput = {
	admittedTools?: readonly ToolDefinition[];
};

/**
 * The tool array for the turn comes from the admitted tool set. The ordinary
 * before_prompt_build hook cannot see final admitted tools in OpenClaw
 * 2026.12.22, so the hook passes what it knows and this function copies it
 * without inventing tools.
 */
export function buildTools(input: BuildToolsInput = {}): ToolDefinition[] {
	return [...(input.admittedTools ?? [])];
}

export type BuildToolGuidanceInput = {
	pluginGuidance?: string;
	mechanics?: readonly string[];
};

/** Plugin-supplied tool guidance plus fixed mechanics that belong inside Tool Use. */
export function buildToolGuidance(input: BuildToolGuidanceInput = {}): string {
	const blocks = [input.pluginGuidance ?? '', ...(input.mechanics ?? [])]
		.map((b) => b.trim())
		.filter(Boolean);
	return blocks.join('\n\n');
}

export type ToolingContextInput = {
	toolNames?: readonly string[];
};

/**
 * Per-turn inventory from the host's finalized tool authority. It names the
 * admitted tool identifiers without guessing invocation mechanics or claiming
 * direct-callability; the model reads the current tool definitions for that.
 */
export function buildToolingContext(input: ToolingContextInput = {}): string {
	const seen = new Set<string>();
	const names: string[] = [];
	for (const raw of input.toolNames ?? []) {
		const name = typeof raw === 'string' ? raw.trim() : '';
		if (!name || seen.has(name)) continue;
		seen.add(name);
		names.push(name);
	}
	if (names.length === 0) return '## Tooling\nNo tools are admitted for this turn.';
	return [
		'## Tooling',
		`Tool identifiers admitted for this turn: ${names.map((n) => `\`${n}\``).join(', ')}.`,
		'Use the current tool definitions for invocation.'
	].join('\n');
}
