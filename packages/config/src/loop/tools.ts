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
 * Per-turn inventory from the host's finalized tool authority. It tells the
 * model which interfaces it can actually call without guessing from config
 * or from the static workspace prompt.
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
	if (names.length === 0) return '';
	return [
		'## Tooling',
		`Tools available this turn. Call each by its exact name: ${names.map((n) => `\`${n}\``).join(', ')}.`,
		'These are your own callable interfaces; use them directly instead of asking your principal to run them.'
	].join('\n');
}
