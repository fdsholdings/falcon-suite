import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	buildSystemPrompt,
	buildPrependContext,
	buildInteraction,
	buildTurnSnapshot,
	buildToolingContext,
	renderWorkspaceFile
} from '../dist/loop/index.js';

const FIXTURE = {
	workspaceFiles: {
		agentsMd: '# AGENTS\n\nStanding rule text.',
		soulMd: 'SOUL body',
		identityMd: 'IDENTITY body',
		workspacePreferences: 'WORKSPACE preferences body',
		personalInstructions: 'PERSONAL instructions body',
		memoryMd: 'MEMORY body',
		projectMemory: 'PROJECT memory body'
	},
	workspaceFacts: {
		workingDirectory: '/work',
		pathGuidance: 'Relative paths resolve from the working directory.'
	},
	tooling: {
		skillsIndex: 'SKILLS index body'
	},
	toolUse: {
		mechanics: 'MECHANICS body'
	},
	interactionTools: ['ask_user', 'progress_card', 'show_widget'],
	runtimeFacts: {
		agentId: 'alpha',
		sessionKey: 'agent:alpha:main',
		host: 'fds',
		os: 'Linux test (x64)'
	}
};

test('the rebuilt prompt opens with AGENTS.md after the standing line and orders every section once', () => {
	const prompt = buildSystemPrompt(FIXTURE);
	assert.match(
		prompt,
		/^Your standing instructions are below\.\n\n# AGENTS\n\nStanding rule text\./
	);
	const headings = [
		'## Persona',
		'## Workspace preferences',
		'## Personal instructions',
		'## Memory',
		'## Context Interpretation',
		'## Workspace',
		'## Your body',
		'## Tooling',
		'## Tool Use',
		'## Tool and Account Care',
		'## Interaction',
		'## Runtime facts'
	];
	let last = -1;
	for (const heading of headings) {
		const at = prompt.indexOf(heading + '\n');
		assert.ok(
			at > last,
			`${heading} should appear after ${headings[headings.indexOf(heading) - 1] ?? 'the standing line'}`
		);
		assert.equal(prompt.split(heading + '\n').length - 1, 1, `${heading} should appear once`);
		last = at;
	}
	assert.ok(!prompt.includes('{{'), 'no placeholder ships literally');
	for (const content of [
		'# AGENTS\n\nStanding rule text.',
		'SOUL body',
		'IDENTITY body',
		'WORKSPACE preferences body',
		'PERSONAL instructions body',
		'MEMORY body',
		'PROJECT memory body'
	]) {
		assert.equal(prompt.split(content).length - 1, 1, `${content} appears once`);
	}
});

test('optional blocks disappear when their source is absent and headings go with them', () => {
	const prompt = buildSystemPrompt({
		workspaceFiles: { agentsMd: 'only agents' },
		runtimeFacts: { agentId: 'alpha' }
	});
	assert.ok(prompt.includes('Your standing instructions are below.'));
	assert.ok(!prompt.includes('## Persona'));
	assert.ok(!prompt.includes('## Workspace preferences'));
	assert.ok(!prompt.includes('## Personal instructions'));
	assert.ok(!prompt.includes('## Memory'));
	assert.ok(!prompt.includes('## Workspace'));
	assert.ok(!prompt.includes('## Tooling'));
	assert.ok(!prompt.includes('## Interaction'));
	assert.ok(prompt.includes('## Context Interpretation'));
	assert.ok(prompt.includes('## Your body'));
	assert.ok(prompt.includes('## Tool Use'));
	assert.ok(prompt.includes('## Tool and Account Care'));
	assert.ok(prompt.includes('Agent: alpha'));
});

test('Interaction usage blocks render only for admitted tools', () => {
	assert.equal(buildInteraction({}), '');
	const withAsk = buildInteraction({ interactionTools: ['ask_user'] });
	assert.ok(withAsk.includes('Use ask_user for a decision only the user can answer'));
	assert.ok(!withAsk.includes('progress_card'));
	assert.ok(!withAsk.includes('Async questions'));
	const asyncOnly = buildInteraction({ codexAsyncQuestions: true });
	assert.equal(
		asyncOnly,
		'Async questions can be non-blocking; their answers arrive as chat messages.'
	);
	const both = buildInteraction({ interactionTools: ['ask_user'], codexAsyncQuestions: true });
	assert.ok(both.includes('Use ask_user') && both.includes('Async questions'));
	const portalOnly = buildInteraction({ interactionTools: ['portal'] });
	assert.ok(portalOnly.includes('portal exposes a local development server.'));
	assert.ok(!portalOnly.includes('screen('));
	const portalAndScreen = buildInteraction({ interactionTools: ['portal', 'screen'] });
	assert.ok(portalAndScreen.includes('screen(action="portal_show")'));
	const suggestOnly = buildInteraction({ interactionTools: ['suggest_task'] });
	assert.ok(!suggestOnly.includes('dismiss_task'));
	const suggestAndDismiss = buildInteraction({
		interactionTools: ['suggest_task', 'dismiss_task']
	});
	assert.ok(suggestAndDismiss.includes('dismiss_task withdraws it.'));
	assert.equal(
		buildInteraction({ interactionTools: ['dismiss_task'] }),
		'dismiss_task withdraws a pending suggested task.'
	);
	assert.equal(
		buildInteraction({ interactionTools: ['suggest_task', 'dismiss_task'] }).split(
			'dismiss_task withdraws'
		).length - 1,
		1
	);
	const emptySnapshot = buildTurnSnapshot({
		...FIXTURE,
		admittedTools: [],
		interactionTools: ['screen']
	});
	assert.ok(!emptySnapshot.systemPrompt.includes('## Interaction'));
	const prompt = buildSystemPrompt({ ...FIXTURE, interactionTools: ['ask_user', 'progress_card'] });
	assert.ok(prompt.includes('## Interaction'));
	assert.ok(!prompt.includes('Use show_widget when a visual helps.'));
});

test('current-time block is per-turn prependContext, outside the system prompt', () => {
	const now = new Date('2026-12-30T02:28:00Z'); // Tue 8:28 PM CST
	const block = buildPrependContext({ now, timeZone: 'America/Chicago' });
	assert.equal(
		block,
		[
			'This context is runtime-generated, not user-authored.',
			'',
			'## Current Time',
			'This message is being sent at: Tuesday, December 29, 2026 at 8:28 PM',
			'Time zone: America/Chicago',
			'Day of week: Tuesday'
		].join('\n')
	);
	const prompt = buildSystemPrompt(FIXTURE);
	assert.ok(!prompt.includes('December 29'));
	assert.ok(!prompt.includes('America/Chicago'));
});

test('same inputs produce the same system prompt bytes across two turns with different times', () => {
	const first = buildTurnSnapshot({
		...FIXTURE,
		prependContext: { now: new Date('2026-12-30T02:00:00Z'), timeZone: 'America/Chicago' }
	});
	const second = buildTurnSnapshot({
		...FIXTURE,
		prependContext: { now: new Date('2026-12-30T03:15:00Z'), timeZone: 'America/Chicago' }
	});
	assert.equal(first.systemPrompt, second.systemPrompt);
	assert.notEqual(first.prependContext, second.prependContext);
	assert.equal(first.version, '2026.12.22.preview5');
	assert.deepEqual(first.tools, []);
});

test('buildTurnSnapshot copies admitted tools, derives their Interaction blocks, and reports the loop version', () => {
	const tools = [{ name: 'read' }, { name: 'exec' }, { name: 'show_widget' }];
	const out = buildTurnSnapshot({ admittedTools: tools, runtimeFacts: { agentId: 'alpha' } });
	assert.deepEqual(out.tools, tools);
	assert.ok(out.systemPrompt.includes('Use show_widget when a visual helps.'));
	assert.ok(!out.systemPrompt.includes('Use ask_user'));
	assert.equal(out.version, '2026.12.22.preview5');
});

test('OpenClaw post-render blocks stay out of the plugin prompt and are named as context', () => {
	const prompt = buildSystemPrompt(FIXTURE);
	assert.ok(!prompt.includes('## Workspace permissions'));
	assert.ok(!prompt.includes('Current model identity:'));
	assert.ok(
		prompt.includes('OpenClaw appends Workspace permissions and the current model identity')
	);
});

test('full fixture prompt matches the reviewed snapshot', async () => {
	const { readFileSync } = await import('node:fs');
	const expected = readFileSync(
		new URL('./fixtures/system-prompt.fixture.txt', import.meta.url),
		'utf8'
	);
	assert.equal(buildSystemPrompt(FIXTURE), expected.replace(/\n$/, ''));
});

test('renderWorkspaceFile keeps short files whole and marks a cut file once at the limit', () => {
	assert.equal(renderWorkspaceFile({ name: 'SOUL.md', content: 'short' }, 20), 'short');
	const content = 'x'.repeat(25);
	const cut = renderWorkspaceFile({ name: 'MEMORY.md', content }, 10);
	assert.ok(cut.startsWith('xxxxxxxxxx\n\n'));
	assert.equal(
		cut.split('[MEMORY.md truncated at 10 characters. Full file on disk.]').length - 1,
		1
	);
	assert.equal(cut.split('xxxxxxxxxx').length - 1, 1);
});

test('tooling projection is used only when complete and matches admitted names', () => {
	const projection = {
		version: 1,
		routes: [
			{
				id: 'exec',
				kind: 'code-mode',
				invocation: 'await tools.shell({ command: "x" })',
				purpose: 'Run shell commands'
			},
			{ id: 'read', kind: 'direct', invocation: 'read' }
		],
		mechanics: 'MECH',
		deferredToolSchemas: 'DIRECTORY'
	};
	const text = buildToolingContext({ toolNames: ['exec', 'read'], projection });
	assert.ok(text.includes('Tools admitted for this turn:'));
	assert.ok(text.includes('Code Mode: `await tools.shell({ command: "x" })`.'));
	assert.ok(text.includes('MECH'));
	assert.ok(text.includes('DIRECTORY'));
	const fallback = buildToolingContext({
		toolNames: ['exec', 'read'],
		projection: { ...projection, routes: [projection.routes[0]] }
	});
	assert.ok(fallback.includes('Tool identifiers admitted for this turn: `exec`, `read`.'));
	const badMechanics = buildToolingContext({
		toolNames: ['exec', 'read'],
		projection: { ...projection, mechanics: [] }
	});
	assert.ok(badMechanics.includes('Tool identifiers admitted'));
});
