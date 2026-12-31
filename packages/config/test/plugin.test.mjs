import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import plugin from '../dist/index.js';

function loadPlugin(stateDir, pluginConfig = {}, config = {}, runtime = undefined) {
	const services = new Map();
	const actions = new Map();
	const hooks = new Map();
	const base = {
		id: 'fredbot-config',
		pluginConfig,
		config,
		...(runtime ? { runtime } : {}),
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
			if (key === 'on')
				return (name, handler, options) => {
					const list = hooks.get(name) ?? [];
					list.push({ handler, options });
					hooks.set(name, list);
				};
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
	const hook = hooks.get('before_prompt_build')[0].handler;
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
	assert.deepEqual(on, {
		ok: true,
		result: {
			agent_id: 'config-test',
			enabled: true,
			memory: { private: true, shared: false, background: true }
		}
	});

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
	assert.deepEqual(overview, {
		ok: true,
		result: {
			switches: { 'config-test': true },
			agents: {
				'config-test': {
					enabled: true,
					memory: { private: true, shared: false, background: true }
				}
			}
		}
	});

	// A restarted plugin keeps the saved switch.
	const restarted = loadPlugin(stateDir);
	assert.ok(
		restarted.hooks.get('before_prompt_build')[0].handler({}, ctxFor('config-test')).systemPrompt
	);

	await actions.get('set').handler({ payload: { agent_id: 'config-test', enabled: false } });
	assert.equal(hook({}, ctxFor('config-test')), undefined);
});

test('memory switches control private, shared and background turns independently', async () => {
	const stateDir = mkdtempSync(join(tmpdir(), 'fredbot-config-state-'));
	const ws = workspace();
	const { hooks, actions } = loadPlugin(stateDir);
	const hook = hooks.get('before_prompt_build')[0].handler;
	const base = { agentId: 'alpha', workspaceDir: ws };
	mkdirSync(join(ws, 'users', 'profile-a'), { recursive: true });
	writeFileSync(join(ws, 'users', 'profile-a', 'USER.md'), 'Personal text.');
	await actions.get('set').handler({ payload: { agent_id: 'alpha', enabled: true } });

	const privateTurn = hook({}, { ...base, sessionKey: 'agent:alpha:main' });
	assert.ok(privateTurn.systemPrompt.includes('MEMORY text.'));
	// The hook cannot resolve the selected profile id, so personal instructions
	// are omitted rather than guessed from users/.
	assert.ok(!privateTurn.systemPrompt.includes('Personal text.'));

	// Shared is off by default.
	const groupTurn = hook({}, { ...base, sessionKey: 'agent:alpha:telegram:group:42' });
	assert.ok(!groupTurn.systemPrompt.includes('MEMORY text.'));

	// Background is on by default, including cron and subagents.
	const cronTurn = hook({}, { ...base, sessionKey: 'agent:alpha:cron:job-1' });
	assert.ok(cronTurn.systemPrompt.includes('MEMORY text.'));
	const subagentTurn = hook({}, { ...base, sessionKey: 'agent:alpha:subagent:abc' });
	assert.ok(subagentTurn.systemPrompt.includes('MEMORY text.'));

	await actions.get('set_memory').handler({
		payload: { agent_id: 'alpha', memory: { shared: true, background: false } }
	});
	assert.ok(
		hook({}, { ...base, sessionKey: 'agent:alpha:telegram:group:42' }).systemPrompt.includes(
			'MEMORY text.'
		)
	);
	assert.ok(
		!hook({}, { ...base, sessionKey: 'agent:alpha:cron:job-1' }).systemPrompt.includes(
			'MEMORY text.'
		)
	);

	// Choices survive switching off and on.
	await actions.get('set').handler({ payload: { agent_id: 'alpha', enabled: false } });
	await actions.get('set').handler({ payload: { agent_id: 'alpha', enabled: true } });
	assert.ok(
		hook({}, { ...base, sessionKey: 'agent:alpha:telegram:group:42' }).systemPrompt.includes(
			'MEMORY text.'
		)
	);
	assert.ok(
		!hook({}, { ...base, sessionKey: 'agent:alpha:cron:job-1' }).systemPrompt.includes(
			'MEMORY text.'
		)
	);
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
	const rendered = hooks.get('before_prompt_build')[0].handler(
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
	const rendered = hooks.get('before_prompt_build')[0].handler(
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

test('a shared destination wins over a background trigger, and ambiguous main turns omit memory', async () => {
	const stateDir = mkdtempSync(join(tmpdir(), 'fredbot-config-state-'));
	const ws = workspace();
	const { hooks, actions } = loadPlugin(stateDir);
	const hook = hooks.get('before_prompt_build')[0].handler;
	await actions.get('set').handler({ payload: { agent_id: 'alpha', enabled: true } });
	const base = { agentId: 'alpha', workspaceDir: ws };

	const scheduledGroup = hook(
		{},
		{ ...base, sessionKey: 'agent:alpha:telegram:group:42', trigger: 'cron' }
	);
	assert.ok(!scheduledGroup.systemPrompt.includes('MEMORY text.'));

	const ambiguousMain = hook(
		{},
		{ ...base, sessionKey: 'agent:alpha:main', memoryAudience: { kind: 'conversation' } }
	);
	assert.ok(!ambiguousMain.systemPrompt.includes('MEMORY text.'));

	const isolatedCron = hook({}, { ...base, sessionKey: 'agent:alpha:cron:job-1' });
	assert.ok(isolatedCron.systemPrompt.includes('MEMORY text.'));
});

function runtimeConfigMock(entries = {}) {
	let cfg = { agents: { entries: structuredClone(entries) } };
	return {
		config: {
			current: () => cfg,
			async mutateConfigFile({ mutate }) {
				const draft = structuredClone(cfg);
				mutate(draft);
				cfg = draft;
			}
		},
		entry: (id) => cfg.agents.entries[id]
	};
}

test('enable sets per-agent contextInjection never and disable restores the prior value', async () => {
	const stateDir = mkdtempSync(join(tmpdir(), 'fredbot-config-state-'));
	const ws = workspace();
	const runtime = runtimeConfigMock({
		alpha: { contextInjection: 'always' },
		beta: {}
	});
	const { actions, hooks } = loadPlugin(stateDir, {}, {}, runtime);

	await actions.get('set').handler({ payload: { agent_id: 'alpha', enabled: true } });
	assert.equal(runtime.entry('alpha').contextInjection, 'never');
	await actions.get('set').handler({ payload: { agent_id: 'beta', enabled: true } });
	assert.equal(runtime.entry('beta').contextInjection, 'never');

	// Another harness is left to stock OpenClaw in v1.
	const ctx = { agentId: 'alpha', sessionKey: 'agent:alpha:main', workspaceDir: ws };
	assert.ok(hooks.get('before_prompt_build')[0].handler({}, ctx).systemPrompt);
	assert.equal(
		hooks.get('before_prompt_build')[0].handler({}, { ...ctx, agentHarnessId: 'codex' }),
		undefined
	);

	await actions.get('set').handler({ payload: { agent_id: 'alpha', enabled: false } });
	assert.equal(runtime.entry('alpha').contextInjection, 'always');
	await actions.get('set').handler({ payload: { agent_id: 'beta', enabled: false } });
	assert.equal('contextInjection' in runtime.entry('beta'), false);
});

test('a failed config write rejects the switch and keeps the prior setting', async () => {
	const stateDir = mkdtempSync(join(tmpdir(), 'fredbot-config-state-'));
	const runtime = runtimeConfigMock({ alpha: { contextInjection: 'always' } });
	runtime.config.mutateConfigFile = async () => {
		throw new Error('config locked');
	};
	const { actions } = loadPlugin(stateDir, {}, {}, runtime);
	const result = await actions
		.get('set')
		.handler({ payload: { agent_id: 'alpha', enabled: true } });
	assert.equal(result.ok, false);
	assert.match(String(result.error ?? ''), /config locked/);
	assert.equal(
		await actions
			.get('overview')
			.handler({ payload: {} })
			.then((v) => v.result.switches.alpha),
		undefined
	);
});

test('disable preserves an operator who removed the override', async () => {
	const stateDir = mkdtempSync(join(tmpdir(), 'fredbot-config-state-'));
	const runtime = runtimeConfigMock({ alpha: { contextInjection: 'always' } });
	const { actions } = loadPlugin(stateDir, {}, {}, runtime);
	await actions.get('set').handler({ payload: { agent_id: 'alpha', enabled: true } });
	delete runtime.entry('alpha').contextInjection;
	await actions.get('set').handler({ payload: { agent_id: 'alpha', enabled: false } });
	assert.equal('contextInjection' in runtime.entry('alpha'), false);
});

test('authorized hook advertises exact finalized tool names and leaves disabled agents alone', async () => {
	const stateDir = mkdtempSync(join(tmpdir(), 'fredbot-config-state-'));
	const ws = workspace();
	const { hooks, actions } = loadPlugin(stateDir);
	const authorized = hooks
		.get('before_prompt_build')
		.find((entry) => entry.options?.requiresToolAuthority);
	assert.ok(authorized, 'authorized prompt hook is registered');
	assert.equal(authorized.options.requiresToolAuthority, 'after-prefilter');
	const ctx = {
		agentId: 'alpha',
		sessionKey: 'agent:alpha:main',
		workspaceDir: ws,
		toolAuthority: { list: () => ['exec', 'read', 'write'] }
	};
	assert.equal(authorized.handler({}, ctx), undefined);
	await actions.get('set').handler({ payload: { agent_id: 'alpha', enabled: true } });
	const result = authorized.handler({}, ctx);
	assert.deepEqual(result, {
		appendContext: [
			'## Tooling',
			'Tool identifiers admitted for this turn: `exec`, `read`, `write`.',
			'Use the current tool definitions for invocation.'
		].join('\n')
	});
	assert.deepEqual(authorized.handler({}, { ...ctx, toolAuthority: { list: () => [] } }), {
		appendContext: '## Tooling\nNo tools are admitted for this turn.'
	});
	assert.equal(authorized.handler({}, { ...ctx, toolAuthority: undefined }), undefined);
	assert.equal(
		authorized.handler(
			{},
			{
				...ctx,
				toolAuthority: {
					list: () => {
						throw new Error('expired');
					}
				}
			}
		),
		undefined
	);
	assert.equal(authorized.handler({}, { ...ctx, agentHarnessId: 'codex' }), undefined);
});

test('authorized hook renders Interaction usage only for admitted tools', async () => {
	const stateDir = mkdtempSync(join(tmpdir(), 'fredbot-config-state-'));
	const ws = workspace();
	const { hooks, actions } = loadPlugin(stateDir);
	const authorized = hooks
		.get('before_prompt_build')
		.find((entry) => entry.options?.requiresToolAuthority);
	await actions.get('set').handler({ payload: { agent_id: 'alpha', enabled: true } });
	const result = authorized.handler(
		{},
		{
			agentId: 'alpha',
			sessionKey: 'agent:alpha:main',
			workspaceDir: ws,
			toolAuthority: { list: () => ['ask_user', 'progress_card'] }
		}
	);
	assert.ok(result.appendContext.includes('## Interaction'));
	assert.ok(result.appendContext.includes('Use ask_user'));
	assert.ok(result.appendContext.includes('Use progress_card'));
	assert.ok(!result.appendContext.includes('screen'));
	assert.ok(!result.appendContext.includes('portal_show'));
	assert.ok(!result.appendContext.includes('Async questions'));
	assert.equal((result.appendContext.match(/## Tooling/g) ?? []).length, 1);
	assert.equal((result.appendContext.match(/## Interaction/g) ?? []).length, 1);
	const padded = authorized.handler(
		{},
		{
			agentId: 'alpha',
			sessionKey: 'agent:alpha:main',
			workspaceDir: ws,
			toolAuthority: { list: () => [' challenge ', 'portal', 'portal'] }
		}
	);
	assert.ok(padded.appendContext.includes('`challenge`'));
	assert.ok(padded.appendContext.includes('portal exposes a local development server.'));
	assert.ok(!padded.appendContext.includes('portal_show'));
});

test('authorized hook uses a valid host projection and falls back on malformed input', async () => {
	const stateDir = mkdtempSync(join(tmpdir(), 'fredbot-config-state-'));
	const ws = workspace();
	const { hooks, actions } = loadPlugin(stateDir);
	const authorized = hooks
		.get('before_prompt_build')
		.find((entry) => entry.options?.requiresToolAuthority);
	await actions.get('set').handler({ payload: { agent_id: 'alpha', enabled: true } });
	const base = { agentId: 'alpha', sessionKey: 'agent:alpha:main', workspaceDir: ws };
	const projection = {
		version: 1,
		routes: [{ id: 'exec', kind: 'code-mode', invocation: 'await tools.shell({ command: "x" })' }]
	};
	const good = authorized.handler(
		{},
		{ ...base, toolAuthority: { list: () => ['exec'], promptProjection: () => projection } }
	);
	assert.ok(good.appendContext.includes('Tools admitted for this turn:'));
	const bad = authorized.handler(
		{},
		{ ...base, toolAuthority: { list: () => ['exec', 'read'], promptProjection: () => projection } }
	);
	assert.ok(bad.appendContext.includes('Tool identifiers admitted for this turn: `exec`, `read`.'));
});

test('shared eligibility excludes known non-embedded paths and honors a host executionPath', async () => {
	const stateDir = mkdtempSync(join(tmpdir(), 'fredbot-config-state-'));
	const ws = workspace();
	const { hooks, actions } = loadPlugin(stateDir);
	const hook = hooks.get('before_prompt_build')[0].handler;
	const authorized = hooks
		.get('before_prompt_build')
		.find((entry) => entry.options?.requiresToolAuthority);
	await actions.get('set').handler({ payload: { agent_id: 'alpha', enabled: true } });
	const ctx = { agentId: 'alpha', sessionKey: 'agent:alpha:main', workspaceDir: ws };
	const authority = { list: () => ['exec'] };
	assert.ok(hook({}, ctx));
	assert.ok(authorized.handler({}, { ...ctx, toolAuthority: authority }).appendContext);
	assert.equal(hook({}, { ...ctx, agentHarnessId: 'codex' }), undefined);
	assert.equal(
		authorized.handler({}, { ...ctx, agentHarnessId: 'codex', toolAuthority: authority }),
		undefined
	);
	assert.ok(hook({}, { ...ctx, agentHarnessId: 'openclaw' }));
	assert.equal(hook({}, { ...ctx, executionPath: 'cli' }), undefined);
	assert.equal(
		authorized.handler({}, { ...ctx, executionPath: 'cli', toolAuthority: authority }),
		undefined
	);
	assert.equal(hook({}, { ...ctx, executionPath: 'embedded', agentHarnessId: 'codex' }), undefined);
	assert.equal(hook({}, { ...ctx, executionPath: 7 }), undefined);
	assert.equal(
		authorized.handler(
			{},
			{
				...ctx,
				executionPath: 'cli',
				toolAuthority: {
					list: () => {
						throw new Error('called');
					}
				}
			}
		),
		undefined
	);
});
