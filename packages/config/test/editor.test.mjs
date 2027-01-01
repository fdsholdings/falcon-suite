import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setImmediate as flush } from 'node:timers/promises';
import { parseHTML } from 'linkedom';
import {
	registerMemoryCapability,
	clearMemoryPluginState
} from 'openclaw/plugin-sdk/memory-host-core';
import plugin from '../dist/index.js';
import { emptyBehavior } from '../dist/behavior.js';

const target = { agent_id: 'alpha' };
const client = {
	connId: 'browser',
	scopes: ['operator.admin'],
	allowsAgent: (id) => id === 'alpha',
	assertCurrent() {}
};
const turn = {
	agentId: 'alpha',
	sessionKey: 'agent:alpha:direct:fresh',
	executionPath: 'embedded',
	runId: 'fresh-turn'
};

function fixture(t, config = {}) {
	const stateDir = mkdtempSync(join(tmpdir(), 'config-replay-'));
	t.after(() => rmSync(stateDir, { recursive: true, force: true }));
	const workspace = join(stateDir, 'workspace');
	const file = join(stateDir, 'fredbot-config', 'switches.json');
	mkdirSync(workspace);
	mkdirSync(join(stateDir, 'fredbot-config'));
	writeFileSync(file, JSON.stringify({ version: 1, switches: { alpha: true } }));
	writeFileSync(join(workspace, 'AGENTS.md'), 'Keep unrelated instructions.');
	writeFileSync(join(workspace, 'USER.md'), 'HIDDEN'.repeat(35));
	writeFileSync(join(workspace, 'MEMORY.md'), 'PRIVATE');
	const actions = new Map(),
		hooks = new Map();
	let service;
	plugin.register({
		id: 'fredbot-config',
		config,
		pluginConfig: { maxFileChars: 100 },
		runtime: { agent: { resolveAgentWorkspaceDir: () => workspace } },
		session: {
			controls: {
				registerSessionAction(action) {
					actions.set(action.id, action);
				}
			}
		},
		registerService(s) {
			service = s;
		},
		on(name, handler, options) {
			hooks.set(options?.requiresToolAuthority ? 'authorized' : name, handler);
		},
		logger: { warn() {} }
	});
	function restart() {
		service.stop();
		service.start({ stateDir });
	}
	service.start({ stateDir });
	t.after(() => service.stop());
	const invoke = (id, payload = target, caller = client) =>
		actions.get(id).handler({ payload, client: caller, agentId: payload.agent_id });
	return {
		file,
		workspace,
		hooks,
		restart,
		invoke,
		build: (ctx = turn) => hooks.get('before_prompt_build')({}, ctx)
	};
}

test('draft only: cancel has no effect, save reaches a fresh eligible model input, restoration preserves workspace and switches', async (t) => {
	const { file, workspace, hooks, restart, invoke, build } = fixture(t);
	const before = readFileSync(file, 'utf8');
	const manifest = JSON.parse(readFileSync(new URL('../openclaw.plugin.json', import.meta.url)));
	const { default: ui } = await import(new URL('../' + manifest.controlUi.entry, import.meta.url));
	const { document, window } = parseHTML('<html><body><main></main></body></html>');
	const prior = globalThis.document;
	globalThis.document = document;
	t.after(() => {
		globalThis.document = prior;
	});
	let page, notify;
	const host = {
		pluginId: ui.id,
		signal: new AbortController().signal,
		ui: {
			registerPage(value) {
				page = value;
			},
			registerNavigation() {}
		},
		agents: { rows: [{ id: 'alpha' }], async refresh() {} },
		subscribe(listener) {
			notify = listener;
			return () => {};
		},
		request(method, { actionId, payload, agentId }) {
			assert.equal(method, 'plugins.sessionAction');
			assert.equal(agentId, payload.agent_id);
			return invoke(actionId, payload);
		}
	};
	ui.activate(host);
	const root = document.querySelector('main');
	const view = page.mount(root, { host });
	t.after(() => view.dispose());
	const find = (label) =>
		[...root.querySelectorAll('button')].find((btn) => btn.textContent === label);
	async function click(label) {
		const btn = find(label);
		assert.ok(btn && !btn.disabled, `Expected enabled ${label}: ${root.textContent}`);
		btn.click();
		await flush();
	}
	const rule = 'Draft only. Ask before sending.';
	function edit() {
		const radio = root.querySelector('input[value="teammate"]');
		radio.checked = true;
		radio.dispatchEvent(new window.Event('change'));
		const area = [...root.querySelectorAll('textarea')].find((input) =>
			input.parentElement.textContent.includes('Standing rules')
		);
		area.value = rule;
		area.dispatchEvent(new window.Event('input'));
		notify();
		assert.equal(area.value, rule);
		assert.ok(find('Save changes').disabled);
	}
	await flush();
	await click('Edit behavior');
	edit();
	await click('Preview changes');
	const block = root.querySelector('pre').textContent;
	assert.match(block, /Teammate/);
	assert.ok(block.includes(rule));
	assert.doesNotMatch(root.textContent, /HIDDEN|PRIVATE/);
	assert.match(root.querySelector('.fc-overflow').textContent, /USER.md.*truncated/);
	assert.ok(!(await build()).systemPrompt.includes(rule));
	await click('Cancel');
	assert.equal(readFileSync(file, 'utf8'), before);
	await click('Edit behavior');
	assert.ok([...root.querySelectorAll('textarea')].every((input) => input.value === ''));
	edit();
	await click('Preview changes');
	await click('Save changes');
	assert.match(root.textContent, /Saved r1/);
	assert.doesNotMatch(readFileSync(file, 'utf8'), /HIDDEN|PRIVATE/);
	await invoke('set_memory', { ...target, memory: { private: false } });
	restart();
	assert.equal((await invoke('behavior')).result.applied, null);
	for (const extra of [
		{ agentId: 'beta' },
		{ executionPath: 'cli' },
		{ agentHarnessId: 'codex' },
		{ executionPath: 'acp' }
	]) {
		assert.equal(await build({ ...turn, ...extra }), undefined);
	}
	const { systemPrompt } = await build({ ...turn, sessionKey: 'agent:alpha:direct:new' });
	assert.ok(systemPrompt.includes(block));
	assert.match(systemPrompt, /Keep unrelated instructions/);
	assert.match(systemPrompt, /USER.md truncated at 100/);
	assert.doesNotMatch(systemPrompt, /PRIVATE/);
	assert.match(systemPrompt, /selected memory provider/);
	assert.equal((await invoke('behavior')).result.last.status, 'rendered');
	await hooks.get('llm_input')({ runId: 'stale-turn', systemPrompt }, turn);
	assert.equal((await invoke('behavior')).result.applied, null);
	await hooks.get('llm_input')({ runId: turn.runId, systemPrompt }, turn);
	await click('Refresh status');
	assert.match(root.textContent, /Last applied: r1/);
	await click('Restore previous');
	await click('Preview changes');
	await click('Save changes');
	assert.match(root.textContent, /Saved r2/);
	assert.ok(!(await build()).systemPrompt.includes(rule));
	assert.equal((await invoke('behavior')).result.memory.private, false);
	assert.equal(readFileSync(join(workspace, 'AGENTS.md'), 'utf8'), 'Keep unrelated instructions.');
});

test('reviewed changes cannot cross an agent, connection, edited draft or newer revision', async (t) => {
	const { invoke, build } = fixture(t);
	const draft = {
		...target,
		revision: 0,
		behavior: { ...emptyBehavior, role: 'chief-of-staff', approval: 'Ask before sending.' }
	};
	const proposal = await invoke('preview_behavior', draft);
	assert.match(proposal.result.block, /Chief of Staff/);
	assert.equal(proposal.result.files.find((x) => x.name === 'MEMORY.md').status, 'included');
	assert.equal(proposal.result.shared.find((x) => x.name === 'MEMORY.md').status, 'excluded');
	assert.equal(proposal.result.background.find((x) => x.name === 'MEMORY.md').status, 'included');
	const save = { ...draft, preview: proposal.result.preview };
	assert.equal((await invoke('behavior', { agent_id: 'beta' })).ok, false);
	assert.equal((await invoke('save_behavior', { ...save, behavior: emptyBehavior })).ok, false);
	assert.equal((await invoke('save_behavior', save, { ...client, connId: 'other' })).ok, false);
	assert.equal((await invoke('save_behavior', save)).ok, true);
	assert.equal((await invoke('save_behavior', save)).ok, false);
	assert.ok((await build()).systemPrompt.includes(proposal.result.block));
});

test('only admitted tools reach provider guidance; readiness cannot certify learning or recall', async (t) => {
	let status = 'ready',
		closed = 0;
	registerMemoryCapability('example', {
		promptBuilder: ({ availableTools }) =>
			availableTools.has('recall') ? ['Provider guidance.'] : [],
		providerRuntime: {
			async open({ purpose, agentId, context }) {
				assert.equal(purpose, 'status');
				assert.equal(agentId, 'alpha');
				assert.equal(context.authority.kind, 'operator');
				return {
					provider: {
						async health() {
							return { status, message: 'HIDDEN' };
						},
						async close() {
							closed++;
						}
					}
				};
			}
		}
	});
	t.after(() => clearMemoryPluginState());
	const { hooks, invoke } = fixture(t, { plugins: { slots: { memory: 'example' } } });
	const guidance = (names) =>
		hooks.get('authorized')({}, { ...turn, toolAuthority: { list: () => names } }).appendContext;
	assert.match(guidance(['recall']), /Provider guidance/);
	assert.doesNotMatch(guidance([]), /Provider guidance/);
	const first = await invoke('provider_status');
	assert.equal(first.result.status, 'incomplete');
	assert.ok(Date.parse(first.result.checkedAt));
	assert.doesNotMatch(JSON.stringify(first), /HIDDEN|healthy/i);
	status = 'degraded';
	assert.equal((await invoke('provider_status')).result.status, 'degraded');
	assert.equal(closed, 2);
	clearMemoryPluginState();
	assert.equal((await invoke('provider_status')).result.status, 'unknown');
});

test('a replaced prompt or a failed build is not confirmation of an applied revision', async (t) => {
	const { invoke, build, hooks } = fixture(t);
	await build();
	await hooks.get('llm_input')({ runId: turn.runId, systemPrompt: 'Stock prompt.' }, turn);
	const observed = (await invoke('behavior')).result;
	assert.equal(observed.applied, null);
	assert.equal(observed.last.status, 'unconfirmed');
	const failing = fixture(t, { agents: { defaults: { userTimezone: 'Not/A-Timezone' } } });
	assert.equal(await failing.build(), undefined);
	const fallback = (await failing.invoke('behavior')).result;
	assert.equal(fallback.last.status, 'fallback');
	assert.equal(fallback.applied, null);
});

test('incompatible state cannot be replaced by saving a behavior or switching on', async (t) => {
	const { file, restart, invoke, build } = fixture(t);
	const incompatible = JSON.stringify({ version: 3, agents: { alpha: { enabled: true } } });
	writeFileSync(file, incompatible);
	restart();
	assert.equal(await build(), undefined);
	assert.equal((await invoke('set', { ...target, enabled: true })).ok, false);
	assert.equal(
		(await invoke('preview_behavior', { ...target, revision: 0, behavior: emptyBehavior })).ok,
		false
	);
	assert.equal(readFileSync(file, 'utf8'), incompatible);
});
