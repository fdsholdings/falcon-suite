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

export type ToolingRoute = {
	id: string;
	kind: 'direct' | 'code-mode' | 'dispatch';
	invocation: string;
	purpose?: string;
};

export type ToolingProjectionV1 = {
	version: 1;
	routes: readonly ToolingRoute[];
	deferredToolSchemas?: string;
	pluginGuidance?: string;
	skillsIndex?: string;
	mcpServerInstructions?: string;
	mechanics?: string;
};

export type ToolingContextInput = {
	toolNames?: readonly string[];
	projection?: ToolingProjectionV1;
};

function cleanBlock(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** Accepts a host projection only when it covers exactly the admitted ids. */
export function validateToolingProjection(
	projection: unknown,
	admitted: readonly string[]
): ToolingProjectionV1 | undefined {
	if (!projection || typeof projection !== 'object') return undefined;
	const p = projection as Partial<ToolingProjectionV1>;
	if (p.version !== 1 || !Array.isArray(p.routes)) return undefined;
	for (const key of [
		'deferredToolSchemas',
		'pluginGuidance',
		'skillsIndex',
		'mcpServerInstructions',
		'mechanics'
	] as const) {
		if (p[key] !== undefined && typeof p[key] !== 'string') return undefined;
	}
	const ids = new Set(admitted);
	const seen = new Set<string>();
	for (const route of p.routes) {
		if (!route || typeof route !== 'object') return undefined;
		const { id, kind, invocation, purpose } = route as Partial<ToolingRoute>;
		if (typeof id !== 'string' || !ids.has(id) || seen.has(id)) return undefined;
		if (kind !== 'direct' && kind !== 'code-mode' && kind !== 'dispatch') return undefined;
		if (typeof invocation !== 'string' || !invocation.trim()) return undefined;
		if (invocation.includes('\n') || invocation.includes('\r') || invocation.includes('`'))
			return undefined;
		if (purpose !== undefined && typeof purpose !== 'string') return undefined;
		if (typeof purpose === 'string' && (purpose.includes('\n') || purpose.includes('\r')))
			return undefined;
		seen.add(id);
	}
	if (seen.size !== ids.size) return undefined;
	return p as ToolingProjectionV1;
}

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
	const projection = validateToolingProjection(input.projection, names);
	if (!projection) {
		return [
			'## Tooling',
			`Tool identifiers admitted for this turn: ${names.map((n) => `\`${n}\``).join(', ')}.`,
			'Use the current tool definitions for invocation.'
		].join('\n');
	}
	const lines = ['## Tooling', 'Tools admitted for this turn:'];
	for (const route of projection.routes) {
		const purpose = route.purpose ? ` — ${route.purpose}` : '';
		const how =
			route.kind === 'direct'
				? `Invoke directly as \`${route.invocation}\``
				: route.kind === 'code-mode'
					? `Code Mode: \`${route.invocation}\``
					: `Dispatch: \`${route.invocation}\``;
		lines.push(`- \`${route.id}\`${purpose}. ${how}.`);
	}
	const blocks = [
		lines.join('\n'),
		cleanBlock(projection.mechanics),
		cleanBlock(projection.deferredToolSchemas),
		cleanBlock(projection.pluginGuidance),
		cleanBlock(projection.skillsIndex),
		cleanBlock(projection.mcpServerInstructions)
	].filter(Boolean);
	return blocks.join('\n\n');
}
