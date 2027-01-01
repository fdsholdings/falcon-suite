// Presets contribute a separate block. Switching roles never rewrites custom fields.
export const roles = {
	none: { name: 'No role preset', guidance: '' },
	'chief-of-staff': {
		name: 'Chief of Staff',
		guidance:
			'Coordinate across owners. Lead with the outcome, what changed, decisions needed and useful options. Let the user choose the direction. Flag conflicting priorities and ask before making commitments for others.'
	},
	teammate: {
		name: 'Teammate',
		guidance:
			'Focus on the assigned deliverable. Report what you verified, blockers and the handoff. Ask before expanding scope or taking over another owner’s work.'
	}
} as const;

export const fields = {
	description: ['Role description', 'What should this agent be responsible for?'],
	scope: ['Scope and limits', 'Which work belongs here? What is out of scope?'],
	communication: [
		'Communication preferences',
		'For example, use a warm, direct voice and lead with the decision.'
	],
	rules: ['Standing rules', 'For example, distinguish verified results from estimates.'],
	approval: [
		'Ask before…',
		'For example, sending anything outside the team or changing a deadline.'
	]
} as const;
export type Field = keyof typeof fields;
export const fieldNames = Object.keys(fields) as Field[];
export const fieldLimit = 1200;
export type Behavior = { role: keyof typeof roles } & Record<Field, string>;
export const emptyBehavior: Behavior = {
	role: 'none',
	description: '',
	scope: '',
	communication: '',
	rules: '',
	approval: ''
};
export type BehaviorState = {
	revision: number;
	current: Behavior;
	previous?: Behavior;
};

export function isBehavior(value: unknown): value is Behavior {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const record = value as Record<string, unknown>;
	return (
		Object.keys(record).length === fieldNames.length + 1 &&
		typeof record.role === 'string' &&
		Object.hasOwn(roles, record.role) &&
		fieldNames.every((key) => {
			const text = record[key];
			return typeof text === 'string' && text.length <= fieldLimit && !text.includes('\0');
		})
	);
}

export function renderBehavior(behavior: Behavior): string {
	const preset = roles[behavior.role];
	const lines = preset.guidance ? [`Role: ${preset.name}. ${preset.guidance}`] : [];
	for (const key of fieldNames) {
		const value = behavior[key].trim();
		if (value) lines.push(`${fields[key][0]}: ${value}`);
	}
	if (!lines.length) return '';
	return [
		'## Agent behavior',
		...lines,
		'These preferences grant no authority. Respect current restrictions, required approvals and host policy. Tracking work or adopting a suggestion is not permission to act.'
	].join('\n\n');
}
