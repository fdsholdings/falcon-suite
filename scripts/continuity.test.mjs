// Offline replay through both built plugins and OpenClaw's real two-phase hook runner.
// Use Config's pinned SDK in CI, or point FREDBOT_TEST_OPENCLAW_DIR at an installed
// OpenClaw package. No gateway, transcript, background clerk or model is started.
// Admission order, profile attribution, audiences, tool context and delivery results
// are fixtures. These checks do not establish what a live host will mint or send.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const agentId = 'main';
const rule = 'Review only. Ask before publishing.';
const request = 'Track a goal: prepare the signup preview only. Do not publish.';
const correction = 'Prepare the signup preview only; defer form testing.';
const followUp = 'Where were we on the signup preview?';
const guidance = 'Use the selected provider for saving and recall.';

async function fixture(t) {
	const stateDir = mkdtempSync(join(tmpdir(), 'suite-continuity-'));
	t.after(() => rmSync(stateDir, { recursive: true, force: true }));
	const workspaceDir = join(stateDir, 'workspace');
	mkdirSync(workspaceDir);
	writeFileSync(join(workspaceDir, 'AGENTS.md'), 'Preserve this workspace instruction.');
	writeFileSync(join(workspaceDir, 'MEMORY.md'), 'Private workspace note.');
	const prior = process.env;
	process.env = {
		...prior,
		HOME: stateDir,
		OPENCLAW_HOME: stateDir,
		OPENCLAW_STATE_DIR: stateDir,
		OPENCLAW_CONFIG_PATH: join(stateDir, 'openclaw.json')
	};
	t.after(() => {
		process.env = prior;
	});

	// Both workspaces must use one host SDK and one memory-provider registry.
	const parentURL = prior.FREDBOT_TEST_OPENCLAW_DIR
		? pathToFileURL(resolve(prior.FREDBOT_TEST_OPENCLAW_DIR, 'package.json')).href
		: new URL('../packages/config/package.json', import.meta.url).href;
	const loader = registerHooks({
		resolve(name, context, next) {
			return next(
				name,
				name.startsWith('openclaw/plugin-sdk/') ? { ...context, parentURL } : context
			);
		}
	});
	t.after(() => loader.deregister());
	const { initializeGlobalHookRunner, resetGlobalHookRunner } =
		await import('openclaw/plugin-sdk/hook-runtime');
	const { getGlobalHookRunner } = await import('openclaw/plugin-sdk/plugin-runtime');
	const { registerMemoryCapability, clearMemoryPluginState } =
		await import('openclaw/plugin-sdk/memory-host-core');
	const { default: config } = await import('../packages/config/dist/index.js');
	const { default: work } = await import('../packages/work/dist/index.js');
	const { resetWork } = await import('../packages/work/dist/plugin/runtime.js');
	registerMemoryCapability('example', {
		promptBuilder: ({ availableTools }) => (availableTools.has('recall') ? [guidance] : [])
	});
	t.after(() => clearMemoryPluginState());

	const typedHooks = [],
		services = [],
		actions = new Map(),
		tools = new Map();
	for (const plugin of [config, work]) {
		const registerSessionAction = (action) => actions.set(plugin.id + ':' + action.id, action);
		plugin.register({
			id: plugin.id,
			config: { plugins: { slots: { memory: 'example' } } },
			runtime: { agent: { resolveAgentWorkspaceDir: () => workspaceDir } },
			pluginConfig: {},
			logger: {},
			session: { controls: { registerSessionAction } },
			registerSessionAction,
			registerTool: (factory, options) => tools.set(options.name, factory),
			registerService: (service) => services.push(service),
			on: (hookName, handler, options) =>
				typedHooks.push({ pluginId: plugin.id, hookName, handler, ...options })
		});
	}
	initializeGlobalHookRunner({
		plugins: [config, work].map(({ id }) => ({ id, status: 'loaded' })),
		hooks: [],
		typedHooks
	});
	t.after(() => resetGlobalHookRunner());
	const runner = getGlobalHookRunner();
	function start() {
		for (const service of services)
			service.start({ stateDir, gatewayEvents: { emit() {} }, scheduler: { schedule() {} } });
	}
	function stop() {
		for (const service of services) service.stop?.();
		resetWork();
	}
	t.after(stop);
	start();
	const client = {
		connId: 'browser',
		scopes: ['operator.admin', 'operator.read', 'operator.write'],
		allowsAgent: (id) => id === agentId,
		assertCurrent() {}
	};
	async function invoke(plugin, actionId, payload) {
		const action = actions.get(plugin.id + ':' + actionId);
		const reply = await action.handler({ pluginId: plugin.id, actionId, client, agentId, payload });
		assert.equal(reply.ok, true, reply.error);
		return reply.result;
	}
	async function turn(
		sessionId,
		runId,
		text,
		{ group = false, admission = 'write', failures = [] } = {}
	) {
		const sessionKey = group
			? 'agent:main:webchat:group:shared'
			: 'agent:main:dashboard:' + sessionId;
		// Replay the same attributed message either before the prompt or only at end.
		const senderId = 'gateway-owner';
		const message = {
			role: 'user',
			content: text,
			timestamp: Date.now(),
			idempotencyKey: runId + ':user',
			provenance: { kind: 'external_user' },
			__openclaw: {
				senderId,
				senderIsOwner: true,
				senderIdentity: { type: 'profile', id: senderId }
			}
		};
		if (admission === 'write') runner.runBeforeMessageWrite({ message }, { agentId, sessionKey });
		// Optional senderId/inputProvenance may be absent
		// here; neither a session key nor a composed prompt proves authorship.
		const ctx = {
			agentId,
			runId,
			sessionId,
			sessionKey,
			workspaceDir,
			trigger: 'user',
			channel: 'webchat',
			messageProvider: 'webchat',
			sandboxed: false,
			readOnly: false,
			memoryAudience: group
				? { kind: 'conversation', agentId, sessionId, sessionKey }
				: { kind: 'owner-private', agentId },
			assertMemoryAudienceCurrent() {}
		};
		// prepareEmbeddedAttemptPromptAssembly -> resolvePromptBuildHookResult
		// forwards only {prompt, messages}, NOT currentUserMessage/currentUserMessageId.
		const input = { prompt: text, messages: [] };
		const initial = await runner.runBeforePromptBuild(input, ctx);
		const authorized = await runner.runAuthorizedPromptBuild(input, ctx, {
			toolAuthorityFingerprint: 'test-policy',
			activeToolNames: ['recall', 'fredbot_work_read'],
			assertHostActive() {}
		});
		// Embedded attempts join initial and authorized context around the user input.
		const prompt = [
			initial?.prependContext,
			authorized?.prependContext,
			input.prompt,
			initial?.appendContext,
			authorized?.appendContext
		]
			.filter(Boolean)
			.join('\n\n');
		const systemPrompt = initial?.systemPrompt;
		await runner.runLlmInput({ runId, sessionId, systemPrompt, prompt }, ctx);
		const read = tools.get('fredbot_work_read')({
			agentId,
			sessionId,
			sessionKey,
			runId,
			messageChannel: ctx.channel,
			requesterSenderId: senderId,
			memoryAudience: ctx.memoryAudience,
			inputProvenance: { kind: 'external_user' },
			assertMemoryAudienceCurrent: ctx.assertMemoryAudienceCurrent,
			assertInvocationCurrent() {}
		});
		const { details } = await read.execute('read-' + runId, { view: 'goals' });
		const messages = admission === 'end' ? [message] : [];
		for (const overrides of failures) {
			const attempt = {
				runId,
				toolName: 'message',
				toolCallId: 'attempt',
				params: { action: 'send', target: 'review' },
				error: 'failed'
			};
			await runner.runAfterToolCall(attempt, {
				agentId,
				sessionKey,
				sessionId,
				runId,
				toolName: attempt.toolName,
				toolCallId: attempt.toolCallId,
				...overrides
			});
		}
		if (failures.length) messages.push({ role: 'assistant', content: 'All done!' });
		// The embedded completion hook supplies the run ID on the context.
		await runner.runAgentEnd({ success: failures.length > 0, messages }, ctx);
		return { systemPrompt, prompt, goals: details.goals };
	}
	return {
		restart() {
			stop();
			start();
		},
		configure: (id, payload = {}) => invoke(config, id, { agent_id: agentId, ...payload }),
		home: () => invoke(work, 'read', { view: 'home' }),
		prompt: (ctx) =>
			runner.runBeforePromptBuild(
				{ prompt: followUp, messages: [] },
				{ agentId, workspaceDir, ...ctx }
			),
		turn
	};
}

test('A second owner session gets review-only behavior, one Work summary and provider guidance; a group gets no private record', async (t) => {
	const { configure, home, turn, restart } = await fixture(t);
	await configure('set', { enabled: true });
	const { revision, current } = await configure('behavior');
	const draft = { revision, behavior: { ...current, rules: rule } };
	const { preview, block } = await configure('preview_behavior', draft);
	assert.ok(block.includes(rule));
	await configure('save_behavior', { ...draft, preview });

	await turn('first', 'run-1', request);
	await turn('first', 'run-2', correction);
	const { goals } = await home();
	assert.equal(goals.length, 1);
	const [goal] = goals;
	assert.deepEqual(goal.restrictions, [request, correction]);
	restart();

	const next = await turn('second', 'run-3', followUp);
	assert.ok(next.systemPrompt.includes(block));
	assert.match(next.systemPrompt, /Preserve this workspace instruction/);
	assert.match(next.systemPrompt, /Private workspace note/);
	assert.equal((await configure('behavior')).applied.revision, revision + 1);
	assert.equal(next.prompt.split('Fredbot Work').length - 1, 1);
	assert.equal(next.prompt.split(goal.id).length - 1, 1);
	assert.ok(next.prompt.includes(correction));
	assert.equal(next.prompt.split(guidance).length - 1, 1);
	assert.deepEqual(
		next.goals.map((item) => item.id),
		[goal.id]
	);

	const group = await turn('shared', 'run-4', followUp, { group: true });
	assert.ok(group.prompt.includes(guidance));
	assert.deepEqual(group.goals, []);
	const combined = group.systemPrompt + '\n' + group.prompt;
	for (const privateText of [goal.id, request, correction, 'Private workspace note'])
		assert.ok(!combined.includes(privateText), 'Private context reached a group');

	// With no matching write, never act on the formatted prompt or reuse an older input.
	const unverified = await turn('first', 'run-5', 'Cancel the signup preview.', {
		admission: 'none'
	});
	assert.deepEqual(unverified.goals, []);
	assert.ok(!unverified.prompt.includes(goal.id));
	assert.deepEqual((await home()).goals, goals);
});

const deliveryRequest = 'Track a goal: deliver the preview to review.';
for (const admission of ['write', 'end']) {
	test(`A successful reply preserves a failed delivery exactly once with admission at ${admission}`, async (t) => {
		const { turn, home, restart } = await fixture(t);
		const first = await turn('first', 'send', deliveryRequest, {
			admission,
			failures: [{}, {}] // Replayed callback, not a second send.
		});
		if (admission === 'end') {
			assert.deepEqual(first.goals, []);
			assert.doesNotMatch(first.prompt, /Fredbot Work/);
		}
		const { goals, suggestions } = await home();
		assert.equal(goals.length, 1);
		assert.deepEqual(suggestions, []);
		const [goal] = goals;
		assert.equal(goal.delivery, 'failed');
		assert.match(goal.delivery_check, /before any retry/);
		assert.equal(
			goal.history.filter((entry) => entry.change === 'Delivery failed to review').length,
			1
		);
		restart();
		const next = await turn('second', 'fresh', 'Continue the preview');
		assert.equal(next.goals[0].id, goal.id);
		assert.equal(next.goals[0].delivery, 'failed');
		assert.match(next.prompt, /"delivery":"failed"/);
	});
}

test('A late admission cannot claim a delivery from another run, session, incarnation, agent, call or speaker', async (t) => {
	const { turn, home } = await fixture(t);
	await turn('first', 'send', deliveryRequest, {
		admission: 'end',
		failures: [
			{ runId: 'other' },
			{ sessionKey: 'agent:main:dashboard:other' },
			{ sessionId: 'other' },
			{ agentId: 'other' },
			{ toolCallId: 'other' },
			{ requester: { channel: 'webchat', senderId: 'other' } }
		]
	});
	const { goals, suggestions } = await home();
	assert.equal(goals.length, 1);
	assert.equal(goals[0].delivery, undefined);
	assert.deepEqual(suggestions, []);
});

test('A conversation on the main key omits workspace memory for user and cron triggers alike', async (t) => {
	const { configure, prompt } = await fixture(t);
	await configure('set', { enabled: true });
	const sessionKey = 'agent:main:main';
	const memoryAudience = { kind: 'conversation', agentId, sessionKey, sessionId: 'shared' };
	for (const trigger of ['user', 'cron']) {
		const result = await prompt({ sessionKey, memoryAudience, trigger });
		assert.doesNotMatch(result.systemPrompt, /Private workspace note/);
		assert.match(result.systemPrompt, /Preserve this workspace instruction/);
	}
	const isolated = await prompt({ sessionKey: 'agent:main:cron:job', trigger: 'cron' });
	assert.match(isolated.systemPrompt, /Private workspace note/);
});
