import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import plugin from '../dist/index.js';

function loadPlugin(stateDir, pluginConfig = {}, config = {}) {
	const services = new Map();
	const actions = new Map();
	const hooks = new Map();
	const base = {
		id: 'fredbot-config',
		pluginConfig,
		config,
		logger: { warn() {}, info() {}, debug() {} }
	};
	const api = new Proxy(base, {
		get(target, key) {
			if (key in target) return target[key];
			if (key === 'registerService') return (service) => services.set(service.id, service);
			if (key === 'session')
				return {
					controls: {
						registerSessionAction: (action) => actions.set(action.id, action)
					}
				};
			if (key === 'on') return (name, handler) => hooks.set(name, handler);
			return () => {};
		}
	});
	plugin.register(api);
	const service = services.get('fredbot-config');
	service.start({ stateDir });
	return { service, actions, hooks };
}

function workspace() {
	const dir = mkdtempSync(join(tmpdir(), 'fredbot-config-workspace-'));
	writeFileSync(join(dir, 'AGENTS.md'), '# AGENTS\n\nRule text.');
	writeFileSync(join(dir, 'SOUL.md'), 'SOUL text.');
	writeFileSync(join(dir, 'MEMORY.md'), 'MEMORY text.');
	return dir;
}

test('hook returns nothing until an agent is switched on, and returns the v1 prompt only for that agent', async () => {
	const stateDir = mkdtempSync(join(tmpdir(), 'fredbot-config-state-'));
	const ws = workspace();
	const { actions, hooks } = loadPlugin(stateDir);
	const hook = hooks.get('before_prompt_build');
	assert.equal(typeof hook, 'function');

	const ctxFor = (agentId) => ({
		agentId,
		sessionKey: `agent:${agentId}:main`,
		workspaceDir: ws,
		memoryAudience: { kind: 'owner-private', agentId }
	});

	assert.equal(hook({}, ctxFor('config-test')), undefined);

	const on = await actions.get('set').handler({
		payload: { agent_id: 'config-test', enabled: true }
	});
	assert.deepEqual(on, { ok: true, result: { agent_id: 'config-test', enabled: true } });

	const rendered = hook({}, ctxFor('config-test'));
	assert.ok(rendered);
	assert.match(
		rendered.systemPrompt,
		/^Your standing instructions are below\.\n\n# AGENTS\n\nRule text\./
	);
	assert.ok(rendered.systemPrompt.includes('SOUL text.'));
	assert.ok(rendered.systemPrompt.includes('MEMORY text.'));
	assert.ok(rendered.prependContext.includes('## Current Time'));
	assert.ok(!rendered.systemPrompt.includes('## Current Time'));
	assert.equal(hook({}, ctxFor('config-control')), undefined);

	const overview = await actions.get('overview').handler({ payload: {} });
	assert.deepEqual(overview, { ok: true, result: { switches: { 'config-test': true } } });

	// A restarted plugin keeps the saved switch.
	const restarted = loadPlugin(stateDir);
	assert.ok(restarted.hooks.get('before_prompt_build')({}, ctxFor('config-test')).systemPrompt);

	await actions.get('set').handler({ payload: { agent_id: 'config-test', enabled: false } });
	assert.equal(hook({}, ctxFor('config-test')), undefined);
});

test('MEMORY.md stays out of group and subagent sessions', () => {
	const stateDir = mkdtempSync(join(tmpdir(), 'fredbot-config-state-'));
	const ws = workspace();
	const { hooks, actions } = loadPlugin(stateDir);
	const hook = hooks.get('before_prompt_build');
	const base = { agentId: 'alpha', workspaceDir: ws };
	mkdirSync(join(ws, 'users', 'profile-a'), { recursive: true });
	writeFileSync(join(ws, 'users', 'profile-a', 'USER.md'), 'Personal text.');
	return actions
		.get('set')
		.handler({ payload: { agent_id: 'alpha', enabled: true } })
		.then(() => {
			const privateTurn = hook(
				{},
				{ ...base, sessionKey: 'agent:alpha:main', memoryAudience: { kind: 'owner-private' } }
			);
			assert.ok(privateTurn.systemPrompt.includes('MEMORY text.'));
			// The hook cannot resolve the selected profile id, so personal
			// instructions are omitted rather than guessed from users/.
			assert.ok(!privateTurn.systemPrompt.includes('Personal text.'));
			const groupTurn = hook(
				{},
				{
					...base,
					sessionKey: 'agent:alpha:telegram:group:42',
					memoryAudience: { kind: 'conversation' }
				}
			);
			assert.ok(!groupTurn.systemPrompt.includes('MEMORY text.'));
			assert.ok(!groupTurn.systemPrompt.includes('Personal text.'));
			const subagentTurn = hook({}, { ...base, sessionKey: 'agent:alpha:subagent:abc' });
			assert.ok(!subagentTurn.systemPrompt.includes('MEMORY text.'));
			const unknownAudience = hook({}, { ...base, sessionKey: 'agent:alpha:telegram:group:42' });
			assert.ok(!unknownAudience.systemPrompt.includes('MEMORY text.'));
		});
});

test('config schema parses maxFileChars and the configured limit reaches rendering', async () => {
	assert.equal(plugin.configSchema.safeParse({ maxFileChars: 100 }).success, true);
	assert.equal(plugin.configSchema.safeParse({ maxFileChars: 50 }).success, false);
	assert.equal(plugin.configSchema.safeParse({ other: true }).success, false);

	const stateDir = mkdtempSync(join(tmpdir(), 'fredbot-config-state-'));
	const ws = mkdtempSync(join(tmpdir(), 'fredbot-config-workspace-'));
	const long = 'A'.repeat(150);
	writeFileSync(join(ws, 'AGENTS.md'), long);
	const { actions, hooks } = loadPlugin(stateDir, { maxFileChars: 100 });
	await actions.get('set').handler({ payload: { agent_id: 'alpha', enabled: true } });
	const rendered = hooks.get('before_prompt_build')(
		{},
		{
			agentId: 'alpha',
			sessionKey: 'agent:alpha:main',
			workspaceDir: ws,
			memoryAudience: { kind: 'owner-private' }
		}
	);
	assert.ok(
		rendered.systemPrompt.includes(
			'A'.repeat(100) + '\n\n[AGENTS.md truncated at 100 characters. Full file on disk.]'
		)
	);
	assert.ok(!rendered.systemPrompt.includes('A'.repeat(101)));
});

test('current-time block uses the configured user timezone', async () => {
	const stateDir = mkdtempSync(join(tmpdir(), 'fredbot-config-state-'));
	const ws = workspace();
	const { actions, hooks } = loadPlugin(
		stateDir,
		{},
		{
			agents: { defaults: { userTimezone: 'Pacific/Kiritimati' } }
		}
	);
	await actions.get('set').handler({ payload: { agent_id: 'alpha', enabled: true } });
	const rendered = hooks.get('before_prompt_build')(
		{},
		{
			agentId: 'alpha',
			sessionKey: 'agent:alpha:main',
			workspaceDir: ws,
			memoryAudience: { kind: 'owner-private' }
		}
	);
	assert.ok(rendered.prependContext.includes('Time zone: Pacific/Kiritimati'));
	assert.ok(!rendered.systemPrompt.includes('Pacific/Kiritimati'));
});
