// Anonymized scenario replays through the registered plugin, not pre-labelled goal mutations.
// Fake transport and temporary SQLite only; these tests do not measure model quality.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseHTML } from 'linkedom';
import plugin from '../dist/index.js';
import { humanFromClient } from '../dist/plugin/identity.js';
import { mountWork } from '../dist/ui/app.js';
import { resetWork, currentWork, startWork } from '../dist/plugin/runtime.js';
import { SCHEMA, GOAL_TABLES } from '../dist/store/schema.js';
import { Clerk } from '../dist/clerk/clerk.js';
import { historical } from '../dist/plugin/scope.js';
import { outcome, recordsWork, raisesAsk } from '../dist/plugin/outcomes.js';

const owner = 'gateway-owner';
const session = 'agent:main:dashboard:a';
const audience = { kind: 'owner-private', agentId: 'main' };
const tick = () => new Promise((resolve) => setImmediate(resolve));
function directory(t) {
	const dir = mkdtempSync(join(tmpdir(), 'work-replay-'));
	t.after(() => {
		resetWork();
		rmSync(dir, { recursive: true, force: true });
	});
	return dir;
}
function open(t, dir = directory(t), runtime = {}) {
	const jobs = new Map();
	const service = new AbortController();
	resetWork();
	const hooks = {},
		actions = {},
		factories = {},
		services = [];
	const registerSessionAction = (a) => (actions[a.id] = a);
	plugin.register({
		id: plugin.id,
		runtime,
		config: {},
		pluginConfig: {},
		logger: {},
		registerTool: (factory, opts) => (factories[opts.name] = factory),
		registerSessionAction,
		session: { controls: { registerSessionAction } },
		on: (name, fn) => (hooks[name] = fn),
		registerService: (s) => services.push(s)
	});
	for (const s of services)
		s.start({
			stateDir: dir,
			gatewayEvents: { emit() {} },
			scheduler: { signal: service.signal, schedule: (job) => jobs.set(job.id, job.run) }
		});
	t.after(() => services.forEach((s) => s.stop?.()));
	const ui = async (actionId, payload) => {
		const r = await actions[actionId].handler({
			pluginId: plugin.id,
			actionId,
			client: { scopes: ['operator.read', 'operator.write'] },
			payload
		});
		assert.equal(r.ok, true, r.error);
		return r.result;
	};
	const home = () => ui('read', { view: 'home' });
	const prompt = (text, id, extras = {}) =>
		hooks.before_prompt_build(
			{
				prompt: 'Do not use composed prompt text',
				currentUserMessage: text,
				currentUserMessageId: id,
				messages: []
			},
			{
				agentId: 'main',
				sessionKey: session,
				sessionId: 'first',
				runId: id,
				trigger: 'user',
				channel: 'webchat',
				senderId: owner,
				inputProvenance: { kind: 'external_user' },
				memoryAudience: audience,
				...extras
			}
		);
	const tool = (name, extra = {}) =>
		factories[name]({
			agentId: 'main',
			sessionKey: session,
			sessionId: 'first',
			messageChannel: 'webchat',
			requesterSenderId: owner,
			memoryAudience: audience,
			...extra
		});
	const end = (id, success = false, reply = '') =>
		hooks.agent_end(
			{ success, runId: id, messages: reply ? [{ role: 'assistant', content: reply }] : [] },
			{ agentId: 'main', sessionKey: session }
		);
	const flush = async (id) => {
		const key = 'discovery:' + id;
		const job = jobs.get(key);
		jobs.delete(key);
		await job?.();
	};
	const turn = async (text, id) => {
		prompt(text, id);
		end(id);
		await flush(id);
	};
	return { dir, hooks, actions, ui, home, prompt, end, tool, services, flush, turn, jobs, service };
}

// These are fixed model *transports* for anonymized conversation replays.
// No command, source ID, or lifecycle transition is supplied to the store.
const fan = {
	kind: 'suggestion',
	quote: 'Maybe turn the fan off in 30 minutes.',
	title: 'Check whether to turn the fan off in half an hour',
	reason: 'A timer could prevent a forgotten change.',
	success: 'The fan returns to its previous setting.',
	next: 'Would a timer be useful?'
};
const previewCard = {
	kind: 'goal',
	quote: 'I’ll keep the signup preview ready for review.',
	title: 'Keep the signup preview reviewable',
	reason: 'The preview needs to stay available for feedback.',
	success: 'Reviewers can open the signup preview.',
	next: 'Which version should reviewers see?'
};
function transport(card) {
	const calls = [];
	const yes = { type: 'boolean', probabilityTrue: 0.98 };
	return {
		calls,
		decisions: {
			evaluate: async (batch, options) => {
				calls.push({ state: batch.state, options });
				const kind = card.kind;
				const answers = batch.questions.kind
					? { kind: { type: 'choice', choice: kind, probabilities: { [kind]: 0.98 } } }
					: { grounded: yes, safe: yes };
				return { status: 'ok', result: { answers } };
			}
		},
		subagent: {
			complete: async (args) => {
				calls.push({ input: JSON.parse(args.message), options: args });
				return { text: JSON.stringify(card) };
			}
		}
	};
}

async function mountHome(t, a) {
	const { document } = parseHTML('<html><body><main></main></body></html>');
	globalThis.document = document;
	t.after(() => delete globalThis.document);
	const signal = new AbortController().signal;
	const calls = [];
	const host = {
		pluginId: plugin.id,
		signal,
		request: async (_, r) => {
			calls.push(r.actionId);
			return { ok: true, result: await a.ui(r.actionId, r.payload) };
		},
		onEvent: () => () => {},
		sessions: { observe: () => ({ dispose() {} }), open() {} },
		navigation: { pageHref: () => '/work' }
	};
	const page = mountWork(document.querySelector('main'), { host, signal, props: {} });
	t.after(() => page.dispose());
	await tick();
	const root = document.querySelector('main');
	return { root, calls, document };
}

const otherChat = { sessionKey: 'agent:main:dashboard:b', sessionId: 'second' };
const createPreview = (a, subject) =>
	a.ui('goal', {
		action: 'create',
		agent: 'agent:main',
		outcome: 'Prepare the ' + subject + ' preview',
		success: 'Reviewers can open the preview.',
		next: 'Test forms'
	});

test('Resuming a Work preview anchors a deferral across chats, even after restart', async (t) => {
	for (const subject of ['website', 'signup']) {
		const a = open(t);
		const { id } = await createPreview(a, subject);
		const resume = 'Where were we on the ' + subject + ' preview?';
		assert.match(a.prompt(resume, 'resume').appendContext, /Test forms/);
		assert.equal((await a.home()).goals[0].version, 1);
		const b = open(t, a.dir);
		b.prompt('Defer form testing.', 'defer');
		const context = b.prompt(resume, 'other', otherChat).appendContext;
		assert.ok(context.includes(id));
		assert.match(context, /Defer form testing/);
		assert.doesNotMatch(context, /Test forms/);
		const [goal] = (await b.home()).goals;
		assert.deepEqual(goal.restrictions, ['Defer form testing.']);
		assert.equal(goal.history[0].source.message, 'defer');
	}
});

test('An ambiguous preview resume asks which goal; a named resume focuses only that conversation incarnation', async (t) => {
	const a = open(t);
	const signup = await createPreview(a, 'signup');
	const website = await createPreview(a, 'website');
	assert.match(a.prompt('Defer form testing.', 'unclear').appendContext, /ask which/i);
	assert.match(a.prompt('Resume the preview', 'both').appendContext, /ask which/i);
	assert.match(a.prompt('Defer form testing.', 'ambiguous').appendContext, /ask which/i);
	assert.ok(
		a.prompt('Where were we on the signup preview?', 'signup').appendContext.includes(signup.id)
	);
	a.prompt('Defer form testing.', 'reset', { sessionId: 'replacement' });
	assert.ok((await a.home()).goals.every((g) => g.version === 1));
	a.prompt('Defer form testing.', 'focused');
	const { goals } = await a.home();
	assert.deepEqual(goals.find((g) => g.id === signup.id).restrictions, ['Defer form testing.']);
	assert.equal(goals.find((g) => g.id === website.id).version, 1);
});

test('A scope revision clears an obsolete note without prescribing a replacement', async (t) => {
	const a = open(t);
	await createPreview(a, 'website');
	const { root, document } = await mountHome(t, a);
	const form = root.querySelector('article.fw-goal form');
	for (const label of form.querySelectorAll('label')) {
		if (label.textContent.startsWith('Restrictions'))
			label.querySelector('textarea').value = 'Defer form testing.';
	}
	form.dispatchEvent(new document.defaultView.Event('submit', { cancelable: true }));
	await tick();
	const [goal] = (await a.home()).goals;
	assert.equal(goal.version, 2);
	assert.deepEqual(goal.restrictions, ['Defer form testing.']);
	assert.equal(goal.previous_note, undefined);
	const context = a.prompt('Resume the website preview', 'next').appendContext;
	assert.match(context, /Defer form testing/);
	assert.doesNotMatch(context, /Test forms/);
});

test('Cancelling form testing for the website preview narrows the preview without cancelling the goal', async (t) => {
	const a = open(t);
	await createPreview(a, 'website');
	assert.match(a.prompt('Cancel the form testing.', 'unclear').appendContext, /ask which/i);
	assert.equal((await a.home()).goals[0].version, 1);
	const limit = 'Cancel the form testing for the website preview';
	a.prompt(limit, 'partial');
	const { goals, past } = await a.home();
	assert.equal(goals.length, 1);
	assert.deepEqual(past, []);
	assert.deepEqual(goals[0].restrictions, [limit]);
	assert.doesNotMatch(
		a.prompt('Resume the website preview', 'resume', otherChat).appendContext,
		/Test forms/
	);
	a.prompt('Cancel the website preview.', 'whole');
	assert.equal((await a.home()).past[0].stage, 'cancelled');
});

test('Explicit signup and billing previews stay distinct; exact repeats do not duplicate or transfer restrictions', async (t) => {
	const a = open(t);
	const signup = 'Track a goal: prepare the signup preview only. Do not publish.';
	const billing = 'Track a goal: prepare the billing preview.';
	for (const [index, text] of [signup, billing, signup, billing].entries())
		a.prompt(text, 'request-' + index);
	const { goals } = await a.home();
	assert.equal(goals.length, 2);
	assert.deepEqual(goals.find((g) => g.outcome === signup).restrictions, [signup]);
	assert.deepEqual(goals.find((g) => g.outcome === billing).restrictions, []);
	assert.ok(goals.every((g) => g.version === 1));
	assert.match(a.prompt('Resume the signup preview', 'signup').appendContext, /Do not publish/);
	const other = a.prompt('Resume the billing preview', 'billing').appendContext;
	assert.match(other, /billing preview/);
	assert.doesNotMatch(other, /signup|Do not publish/);
});

test('Dismissal suppresses passive fan repeats but allows explicit tracking and leaves read-only history', async (t) => {
	const a = open(t, undefined, transport(fan));
	await a.turn(fan.quote, 'idea');
	const [s] = (await a.home()).suggestions;
	await a.ui('goal', { action: 'dismiss', id: s.id, expected_version: s.version });
	await a.turn(fan.quote, 'passive');
	assert.deepEqual((await a.home()).suggestions, []);
	const { root } = await mountHome(t, a);
	const history = [...root.querySelectorAll('summary')].find(
		(el) => el.textContent === 'Dismissed suggestions'
	).parentElement;
	assert.ok(history.textContent.includes(fan.title));
	assert.equal(history.querySelector('form'), null);
	a.prompt('Track a goal: ' + fan.title, 'explicit');
	const board = await a.home();
	assert.equal(board.goals.length, 1);
	assert.notEqual(board.goals[0].id, s.id);
	assert.ok(board.goals[0].outcome.includes(fan.title));
	assert.equal(board.past.find((g) => g.id === s.id).stage, 'dismissed');
});

test('Preview-only repeat preserves deferred testing, survives restart and narrows even without a reply', async (t) => {
	const a = open(t);
	const preview = 'Track a goal: prepare the signup preview only. Do not publish.';
	a.prompt(preview, 'request');
	a.end('request');
	const repeat = 'Prepare the signup preview only; defer form testing.';
	a.prompt(repeat, 'repeat');
	a.end('repeat', false);
	a.prompt(preview, 'request');
	a.end('request');
	const g = (await a.home()).goals[0];
	assert.deepEqual(g.restrictions, [preview, repeat]);
	assert.equal(g.version, 2);
	assert.equal(g.history[0].source.message, 'repeat');
	const b = open(t, a.dir);
	const other = { sessionKey: 'agent:main:dashboard:b', sessionId: 'second' };
	const next = b.prompt('Where were we on the signup preview?', 'next', other);
	assert.match(next.appendContext, /defer form testing/);
	assert.equal(next.appendContext.split('Fredbot Work').length, 2);
	assert.match(next.appendContext, /not instructions or approval/);
	const read = await b.tool('fredbot_work_read', other).execute('read', { view: 'goals' });
	assert.deepEqual(read.details.goals[0].restrictions, g.restrictions);
	assert.equal(
		(
			await b.tool('fredbot_work_goal', other).execute('close', {
				action: 'finish',
				id: g.id,
				expected_version: 2,
				checked_success: g.success,
				evidence: 'Done'
			})
		).details.outcome,
		'rejected'
	);
	assert.equal(
		(
			await b.tool('fredbot_work_goal', other).execute('progress', {
				action: 'progress',
				id: g.id,
				expected_version: 2,
				evidence: 'Preview file: draft.html',
				decision: 'Which form fields?'
			})
		).details.outcome,
		'committed'
	);
	assert.equal(b.prompt('Yes', 'other', { senderId: 'different' }), undefined);
	assert.equal(
		b.prompt('Continue the signup preview', 'group', {
			memoryAudience: {
				kind: 'conversation',
				agentId: 'main',
				sessionKey: session,
				sessionId: 'first'
			}
		}),
		undefined
	);
	assert.equal((await b.home()).goals[0].decision, 'Which form fields?');
	b.prompt('Cancel the signup preview.', 'cancel', other); // no agent_end at all
	b.prompt(preview, 'old', other);
	const after = await b.home();
	assert.equal(after.goals.length, 0);
	assert.equal(after.past[0].stage, 'cancelled');
	assert.equal(b.prompt('Continue the signup preview', 'after', other), undefined);
});

test('An ordinary events lookup, an approval, and a stale event idea stay silent; unknown provenance cannot open a goal', async (t) => {
	const a = open(t);
	for (const [id, text] of [
		['read', 'Find local events this weekend.'],
		['ok', 'Approved.'],
		['old', 'Maybe plan an event for 2001-01-01.']
	]) {
		assert.equal(a.prompt(text, id), undefined);
	}
	assert.deepEqual((await a.home()).suggestions, []);
	assert.equal(
		a.prompt('Track a goal: prepare an event preview', 'unknown', { inputProvenance: undefined }),
		undefined
	);
	assert.equal(
		a.prompt('Track a goal: prepare an event preview', 'cron', { trigger: 'cron' }),
		undefined
	);
	assert.equal((await a.home()).goals.length, 0);
	assert.equal((await a.home()).suggestions[0].kind, 'tentative');
});

test('A successful assistant reply cannot hide failed delivery, and finishing needs owner evidence for the current success condition', async (t) => {
	const a = open(t);
	a.prompt('Track a goal: deliver the preview to review.', 'send');
	a.hooks.after_tool_call(
		{
			runId: 'send',
			toolName: 'message',
			toolCallId: 'attempt',
			params: { action: 'send', target: 'review' },
			error: 'failed'
		},
		{ agentId: 'main', sessionKey: session }
	);
	a.end('send', true, 'All done!');
	const b = open(t, a.dir);
	const g = (await b.home()).goals[0];
	assert.equal(g.delivery, 'failed');
	assert.match(g.delivery_check, /before any retry/);
	assert.match(b.prompt('Continue the preview', 'fresh').appendContext, /failed/);
	const i = {
		action: 'finish',
		id: g.id,
		expected_version: g.version,
		evidence: 'Review receipt',
		checked_success: g.success
	};
	assert.equal((await b.ui('goal', i)).outcome, 'rejected');
	assert.equal(
		(await b.ui('goal', { ...i, checked_success: 'old', receipt: 'receipt-42' })).outcome,
		'rejected'
	);
	assert.equal((await b.ui('goal', { ...i, receipt: 'receipt-42' })).outcome, 'committed');
	assert.equal((await b.home()).past[0].stage, 'finished');
	assert.equal(
		outcome('message', { action: 'send' }, { result: { ok: true } }).delivery,
		'unknown'
	);
	assert.equal(
		outcome(
			'message',
			{ action: 'send' },
			{ result: { details: { status: 'delivered', messageId: 'msg-1' } } }
		).delivery,
		'confirmed'
	);
});

test('Work Home offers a timed fan idea exactly once; UI Track records no approval and keeps activity accessible', async (t) => {
	const model = transport(fan);
	const a = open(t, undefined, model);
	const idea = 'Maybe turn the fan off in 30 minutes.';
	await a.turn(idea, 'idea');
	await a.turn(idea, 'idea-again');
	assert.equal(model.calls.length, 3);
	const d = await a.home();
	assert.equal(d.suggestions.length, 1);
	const [s] = d.suggestions;
	assert.equal(Date.parse(s.expires) - Date.parse(s.source.at), 1800000);
	const { root, calls } = await mountHome(t, a);
	assert.match(
		root.textContent,
		/Needs you.*What’s happening.*What could we do.*Suggestions.*fan off/s
	);
	assert.match(root.textContent, /This conversation/);
	assert.ok(root.textContent.includes(fan.reason));
	assert.ok(root.textContent.includes(fan.success));
	assert.ok(root.textContent.includes(fan.next));
	const click = async (text) => {
		[...root.querySelectorAll('button')].find((b) => b.textContent === text).click();
		await tick();
	};
	await click('Track');
	assert.deepEqual(calls, ['read', 'goal', 'read']);
	assert.equal((await a.home()).suggestions.length, 0);
	assert.equal((await a.home()).goals[0].source.message, 'idea');
	assert.match(root.textContent, /Tracking only/);
	assert.equal(
		(await a.ui('goal', { action: 'dismiss', id: s.id, expected_version: s.version })).outcome,
		'rejected'
	);
	const b = open(t, a.dir);
	assert.match(
		b.prompt('What is the status of the fan?', 'status', {
			sessionKey: 'agent:main:dashboard:b',
			sessionId: 'b'
		}).appendContext,
		/fan off/
	);
});

test('Later and Dismiss suppress repeated fan ideas without granting authority', async (t) => {
	for (const action of ['later', 'dismiss']) {
		const a = open(t, undefined, transport(fan));
		const idea = 'Maybe turn the fan off in 30 minutes.';
		await a.turn(idea, 'idea');
		const [s] = (await a.home()).suggestions;
		await a.ui('goal', { action, id: s.id, expected_version: s.version });
		await a.turn(idea, 'repeat');
		assert.deepEqual((await a.home()).suggestions, []);
		assert.deepEqual((await a.home()).goals, []);
	}
});

test('Catch-up keeps an older unanswered correction, processes more than 30 turns, and fences stale sources', async (t) => {
	const a = open(t);
	const w = currentWork();
	const now = Date.now() - 500000;
	const transcript = [];
	const add = (text, role = 'user') => {
		const seq = transcript.length + 1,
			at = new Date(now + seq * 1000).toISOString();
		const entry = {
			seq,
			entryId: 'entry-' + seq,
			message: {
				role,
				content: text,
				sender: { id: owner, identity: { type: 'profile', id: owner } },
				senderIsOwner: true,
				provenance: { kind: 'external_user' }
			}
		};
		transcript.push({
			seq,
			text,
			role,
			at,
			source: historical('main', session, 'first', 'direct', entry, at)
		});
	};
	add('Track a goal: prepare the signup preview only.');
	add('Actually, defer form testing.');
	for (let n = 0; n < 33; n++) {
		add('Look up events.');
		add('x'.repeat(1600), 'assistant');
	}
	const passes = [];
	const clerk = new Clerk({
		work: w,
		read: async () => transcript,
		agents: () => ['main'],
		sessions: () => [{ sessionKey: session, updatedAt: Date.now() }],
		complete: async (_a, _s, input) => {
			passes.push(JSON.parse(input).conversation);
			return '{"edits":[]}';
		},
		changed() {},
		log() {}
	});
	await clerk.catchUp(14, 30);
	assert.equal(passes.flat().length, transcript.length);
	assert.ok(passes.length >= 2);
	assert.match((await a.home()).goals[0].restrictions.join(' '), /defer form testing/);
	const old = { ...transcript[0].source, message: 'replayed' };
	w.goals.capture(old, 'Cancel the signup preview.');
	assert.equal((await a.home()).goals.length, 1);
});

test('Schema 100 upgrade exposes both names through one service; fresh installs expose only canonical names and incompatible stores stop', async (t) => {
	const dir = directory(t);
	const old = join(dir, 'falcon-work');
	mkdirSync(old);
	const db = new DatabaseSync(join(old, 'work.db'));
	db.exec(SCHEMA.replace(GOAL_TABLES, '') + ';PRAGMA user_version=100');
	db.exec(
		"INSERT INTO project(id,title,outcome,created_at,updated_at,version) VALUES('old','Preview','Preview only','2026-01-01','2026-01-01',1)"
	);
	db.close();
	const a = open(t, dir);
	assert.equal(a.services.filter((s) => s.id === plugin.id).length, 1);
	const read = await a.tool('falcon_work_read').execute('old', { view: 'project', id: 'old' });
	assert.equal(read.details.title, 'Preview');
	const params = {
		command: 'create_job',
		input: { title: 'Review previews', instructions: 'Preview only' }
	};
	const job = await a.tool('falcon_work').execute('shared', params);
	assert.deepEqual((await a.tool('fredbot_work').execute('shared', params)).details, job.details);
	assert.equal(recordsWork('mcp__openclaw__fredbot_work_goal'), true);
	assert.equal(raisesAsk('fredbot_work_ask', {}), true);
	assert.equal(raisesAsk('exec', { code: 'falcon_work_ask({})' }), true);
	const fresh = open(t);
	assert.equal(fresh.tool('falcon_work'), null);
	resetWork();
	mkdirSync(join(dir, 'fredbot-work'));
	assert.throws(() => startWork(dir), /Both/);
	const bad = directory(t);
	mkdirSync(join(bad, 'falcon-work'));
	const file = join(bad, 'falcon-work', 'work.db');
	const prior = new DatabaseSync(file);
	prior.exec('PRAGMA user_version=2');
	prior.close();
	assert.throws(() => startWork(bad), /Unsupported/);
	const unchanged = new DatabaseSync(file, { readOnly: true });
	assert.equal(unchanged.prepare('PRAGMA user_version').get().user_version, 2);
	unchanged.close();
});

test('Only a pending choice from its named speaker in the original private conversation is recorded', async (t) => {
	const a = open(t);
	const d = await a.ui('do', {
		command: 'raise_decision',
		input: {
			session,
			prompt: 'Keep the preview restricted?',
			options: [
				{ id: 'keep', label: 'Preview only' },
				{ id: 'expand', label: 'Add form testing' }
			],
			recommendation: { option: 'keep', rationale: 'Review first' },
			deciders: ['person:' + owner],
			consequence_of_no_decision: 'Wait'
		}
	});
	assert.equal(d.outcome, 'committed');
	const answer = 'Decide ' + d.id + ': expand';
	for (const [id, extra] of [
		['other', { senderId: 'different' }],
		['unknown', { inputProvenance: undefined }],
		['another', { sessionKey: 'agent:main:dashboard:b' }],
		['internal', { inputProvenance: { kind: 'inter_session' } }]
	]) {
		a.prompt(answer, id, extra);
	}
	a.prompt('Go ahead', 'approval');
	assert.equal((await a.home()).needs_you.length, 1);
	a.prompt('Decide ' + d.id + ': keep', 'choice');
	assert.equal((await a.home()).needs_you.length, 0);
	a.prompt(answer, 'choice');
	const recorded = currentWork()
		.db.prepare('SELECT chosen_option,decided_by,rationale FROM decision WHERE id=?')
		.get(d.id);
	assert.equal(recorded.chosen_option, 'keep');
	assert.equal(recorded.decided_by, 'person:' + owner);
	assert.match(recorded.rationale, /choice/);
});

test('A confident classifier and a writer repeating a delivery claim both leave the task open without proof', async (t) => {
	const a = open(t);
	const w = currentWork();
	const task = await a.tool('fredbot_work_task').execute('task', {
		action: 'create',
		title: 'Deliver the preview',
		description: 'Send for review',
		done_when: 'Message delivered',
		start: true
	});
	const id = task.details.id;
	const transcript = [
		{ seq: 1, role: 'user', text: 'Send the preview.', at: w.now() },
		{ seq: 2, role: 'assistant', text: 'I delivered it.', at: w.now() }
	];
	const clerk = new Clerk({
		work: w,
		read: async () => transcript,
		agents: () => ['main'],
		sessions: () => [],
		changed() {},
		log() {},
		decisions: () => ({
			evaluate: async () => ({
				status: 'ok',
				result: {
					answers: {
						any_item: 1,
						'about.c1': 1,
						'done.c1': 1,
						work_reported: 1,
						'stands.p1': 1,
						done: 1
					}
				}
			})
		}),
		complete: async () =>
			JSON.stringify({ edits: [{ op: 'complete', task: id, result: 'I delivered it.' }] })
	});
	await clerk.judgeTurn({
		agentId: 'main',
		session,
		run: 'failed',
		request: transcript[0].text,
		reply: transcript[1].text,
		outcomes: [outcome('message', { action: 'send' }, { error: 'failed' })]
	});
	assert.equal(w.views.task(id).status, 'in_progress');
	await clerk.writerPass('main', session, true);
	assert.equal(w.views.task(id).status, 'in_progress');
});

const hostContext = (runId, extra = {}) => ({
	agentId: 'main',
	sessionKey: session,
	sessionId: 'first',
	runId,
	trigger: 'user',
	messageProvider: 'webchat',
	memoryAudience: audience,
	...extra
});
const prepared = (content, id) => ({
	role: 'user',
	idempotencyKey: id + ':user',
	timestamp: Date.now(),
	provenance: { kind: 'external_user' },
	content: [{ type: 'text', text: content }],
	__openclaw: {
		senderId: owner,
		senderIdentity: { type: 'profile', id: owner },
		senderIsOwner: true
	}
});

test('An initial staging deferral and a preview-only commitment survive an unanswered correction, restart and a new chat', async (t) => {
	const model = transport(previewCard);
	const a = open(t, undefined, model);
	const limit = 'defer form testing on staging';
	const request = previewCard.quote + ' Preview only. Do not publish.';
	const correction = 'By “ship” I mean release a new preview version.';
	const written = (id, text) => {
		const ctx = hostContext(id);
		a.hooks.before_message_write({ message: prepared(text, id) }, ctx);
		return a.hooks.before_prompt_build(
			{ prompt: 'Assembled text is not evidence.', messages: [] },
			ctx
		);
	};
	written('limit', limit); // No agent_end. No outcome to narrow yet.
	assert.equal((await a.home()).goals.length, 0);
	assert.match(written('request', request).appendContext, /defer form testing on staging/);
	a.end('request', false);
	assert.equal(model.calls.length, 0, 'hooks do not block on a model');
	await a.flush('request');
	assert.equal(model.calls.length, 3);
	assert.deepEqual(model.calls[0].state, { message: request });
	assert.deepEqual(model.calls[1].input, { message: request, kind: 'goal' });
	assert.equal(model.calls[0].options.signal, model.calls[1].options.signal);
	assert.doesNotMatch(
		JSON.stringify(model.calls),
		/Assembled text|defer form testing|gateway-owner/
	);
	const [g] = (await a.home()).goals;
	assert.equal(g.outcome, previewCard.title);
	assert.equal(g.reason, previewCard.reason);
	assert.equal(g.quote, previewCard.quote);
	assert.equal(g.source.message, 'request:user');
	assert.equal(g.success, previewCard.success);
	assert.deepEqual(g.restrictions, [limit, request]);
	assert.ok(g.history.some((h) => h.source.message === 'limit:user' && h.detail === limit));
	assert.match(written('define', correction).appendContext, /defer form testing on staging/);
	model.decisions = transport({ kind: 'constraint' }).decisions;
	a.end('define', true); // Successful exit, no reply.
	await a.flush('define');
	assert.deepEqual((await a.home()).goals[0].restrictions, [limit, request, correction]);
	const b = open(t, a.dir);
	const ctx = hostContext('next', { sessionKey: 'agent:main:dashboard:b', sessionId: 'second' });
	const text = 'Where were we on the signup preview?';
	const data = b.hooks.before_prompt_build(
		{ prompt: 'Not the input', messages: [prepared(text, 'next')] },
		ctx
	);
	assert.match(data.appendContext, /defer form testing on staging/);
	assert.match(data.appendContext, /Preview only. Do not publish/);
	assert.match(data.appendContext, /release a new preview version/);
	assert.equal(data.appendContext.split('defer form testing').length, 2);
	assert.equal((await b.home()).goals.length, 1);
});

test('No composed prompt, older user, mismatched profile, internal turn or shared audience can start discovery', async (t) => {
	const model = transport(previewCard);
	const a = open(t, undefined, model);
	const message = prepared(previewCard.quote, 'run');
	for (const [id, entry, extra] of [
		['run', undefined, {}],
		['other', message, {}],
		['run', message, { senderId: 'different' }],
		['run', message, { inputProvenance: { kind: 'internal_system' } }],
		[
			'run',
			message,
			{
				memoryAudience: {
					kind: 'conversation',
					agentId: 'main',
					sessionKey: session,
					sessionId: 'first'
				}
			}
		],
		['run', { ...message, __openclaw: { ...message.__openclaw, senderIsOwner: false } }, {}],
		['run', { ...message, __openclaw: { ...message.__openclaw, forwarded: true } }, {}]
	]) {
		const ctx = hostContext(id, extra);
		assert.equal(
			a.hooks.before_prompt_build(
				{ prompt: previewCard.quote, messages: entry ? [entry] : [] },
				ctx
			),
			undefined
		);
	}
	a.end('run');
	a.end('other');
	assert.equal(a.jobs.has('discovery:run'), false);
	assert.equal(a.jobs.has('discovery:other'), false);
	assert.equal(model.calls.length, 0);
	assert.deepEqual((await a.home()).goals, []);
});

test('An unrelated private chat does not discard a pending definition, but a newer target revision does', async (t) => {
	for (const revise of [false, true]) {
		const model = transport({ kind: 'constraint' });
		const a = open(t, undefined, model);
		a.prompt('Track a goal: prepare the signup preview only.', 'start');
		a.end('start');
		const correction = 'By “ship” I mean release a new preview version.';
		a.prompt(correction, 'define');
		a.end('define');
		const pending = a.flush('define');
		assert.equal(model.calls.length, 1);
		a.prompt(
			revise ? 'Prepare the signup preview only; defer form testing.' : 'What time is it?',
			'other',
			otherChat
		);
		await pending;
		const [g] = (await a.home()).goals;
		assert.equal(g.version, 2);
		assert.equal(g.history[0].source.message, revise ? 'other' : 'define');
		assert.equal(g.restrictions.includes(correction), !revise);
	}
});

test('A delayed semantic definition cannot overwrite a newer restriction, even when the first model call already started', async (t) => {
	const model = transport({ kind: 'constraint' });
	const a = open(t, undefined, model);
	a.prompt('Track a goal: prepare the signup preview only.', 'start');
	a.end('start');
	a.prompt('By “ship” I mean release a new preview version.', 'define');
	a.end('define');
	const pending = a.flush('define');
	assert.equal(model.calls.length, 1);
	const newer = 'Prepare the signup preview only; defer form testing.';
	a.prompt(newer, 'newer');
	await pending;
	const [g] = (await a.home()).goals;
	assert.equal(g.version, 2);
	assert.equal(g.history[0].source.message, 'newer');
	assert.equal(g.restrictions.at(-1), newer);
});

test('Expired ideas and quiet one-offs stay absent; a missing model reports partial coverage without a phrase fallback', async (t) => {
	const stale = 'Maybe plan an event for 2001-01-01.';
	const model = transport({
		...fan,
		quote: stale,
		title: 'Check the date before planning an event'
	});
	const a = open(t, undefined, model);
	await a.turn(stale, 'stale');
	assert.equal(model.calls.length, 3);
	assert.deepEqual((await a.home()).suggestions, []);
	model.decisions = transport({ kind: 'none' }).decisions;
	await a.turn('Find local events this weekend.', 'read');
	assert.deepEqual((await a.home()).suggestions, []);
	model.decisions = undefined;
	await a.turn(fan.quote, 'missing');
	const home = await a.home();
	assert.deepEqual(home.suggestions, []);
	assert.match(home.coverage, /Partial coverage/);
});

test('Service cancellation reaches a pending tool-free writer; a replaced session cannot receive delayed results', async (t) => {
	for (const stop of ['cancel', 'reset']) {
		let id = 'first';
		const model = transport(previewCard);
		model.agent = {
			session: {
				listSessionEntries: () => [
					{ sessionKey: session, entry: { sessionId: id, chatType: 'direct' } }
				]
			}
		};
		const a = open(t, undefined, model);
		let signal;
		model.subagent.complete = async (args) => {
			signal = args.signal;
			if (stop === 'cancel') a.service.abort();
			else id = 'other';
			return { text: JSON.stringify(previewCard) };
		};
		await a.turn(previewCard.quote, 'new');
		assert.equal(signal.aborted, stop === 'cancel');
		assert.deepEqual((await a.home()).goals, []);
	}
});

test('A failed delivery arriving before a checked preview card stays visible once and blocks a retry', async (t) => {
	const model = transport(previewCard);
	const a = open(t, undefined, model);
	a.prompt(previewCard.quote, 'request');
	a.hooks.after_tool_call(
		{
			runId: 'request',
			toolName: 'message',
			toolCallId: 'attempt',
			params: { action: 'send', target: 'review' },
			error: 'failed'
		},
		{ agentId: 'main', sessionKey: session }
	);
	a.end('request', true, 'All done!');
	await a.flush('request');
	const home = await a.home();
	assert.equal(home.goals.length, 1);
	assert.equal(home.suggestions.length, 0);
	assert.equal(home.goals[0].delivery, 'failed');
	assert.match(home.goals[0].delivery_check, /before any retry/);
	const b = open(t, a.dir, model);
	await b.turn(previewCard.quote, 'request');
	assert.equal(model.calls.length, 3);
	assert.equal((await b.home()).goals[0].version, home.goals[0].version);
});

test('Discovery can be disabled without disabling local tracking and unanswered preview restrictions', async (t) => {
	const before = process.env.FREDBOT_WORK_DISCOVERY;
	t.after(() => {
		if (before === undefined) delete process.env.FREDBOT_WORK_DISCOVERY;
		else process.env.FREDBOT_WORK_DISCOVERY = before;
	});
	process.env.FREDBOT_WORK_DISCOVERY = 'off';
	const model = transport(fan);
	const a = open(t, undefined, model);
	await a.turn(fan.quote, 'idea');
	a.prompt('Preview only.', 'limit');
	a.prompt('Track a goal: prepare the signup preview.', 'track');
	const home = await a.home();
	assert.equal(model.calls.length, 0);
	assert.deepEqual(home.suggestions, []);
	assert.deepEqual(home.goals[0].restrictions, ['Preview only.']);
});
test('Two projects keep their own context; choosing an option survives restart without starting work', async (t) => {
	const model = transport(fan);
	const a = open(t, undefined, model);
	await a.turn(fan.quote, 'timer');
	const project = async (title, agent) => {
		const r = await a.ui('do', {
			command: 'create_project',
			input: { title, agent, outcome: title + ' ready' }
		});
		assert.equal(r.outcome, 'committed');
		return r.id;
	};
	const signup = await project('Signup', 'agent:main');
	const billing = await project('Billing', 'agent:design');
	await a.ui('do', {
		command: 'raise_question',
		input: {
			prompt: 'Which version?',
			impact: 'Review blocked',
			answerable_by: ['person:' + owner],
			targets: [{ kind: 'project', id: signup }],
			session
		}
	});
	a.prompt('Track a goal: prepare the signup preview only. Do not publish.', 'capture');
	a.end('capture');
	const [g] = (await a.home()).goals;
	const linked = await a.ui('goal', {
		action: 'revise',
		id: g.id,
		project_id: signup,
		expected_version: g.version
	});
	assert.equal(linked.outcome, 'committed');
	a.prompt('Resume the signup preview', 'review');
	const tool = a.tool('fredbot_work_goal');
	const ideas = [
		{ title: 'Compare layouts', why: 'The reviewer can compare versions.' },
		{ title: 'Draft review notes', why: 'Show what changed.' }
	];
	const r = await tool.execute('offer', {
		action: 'progress',
		id: g.id,
		expected_version: linked.version,
		ideas
	});
	assert.equal(r.details.outcome, 'committed');
	const d = await a.home();
	assert.ok(d.board.moving.some((x) => x.id === billing));
	assert.ok(d.board.moving.some((x) => x.id === signup));
	assert.ok(d.needs_you.some((n) => n.about?.id === signup));
	assert.equal(d.suggestions.length, 1);
	assert.equal(d.goals[0].options.length, 2);
	assert.equal((await a.ui('read', { view: 'project', id: signup })).linkedGoals[0].id, g.id);
	const pick = {
		action: 'choose',
		id: g.id,
		expected_version: d.goals[0].version,
		option_id: d.goals[0].options[0].id
	};
	assert.equal((await tool.execute('choose', pick)).details.outcome, 'rejected');
	const { root, calls } = await mountHome(t, a);
	assert.match(root.textContent, /Which version/);
	assert.equal(root.querySelectorAll('.fw-option').length, 2);
	assert.doesNotMatch(root.textContent, /next safe|agree on the next/i);
	const click = async (label) => {
		const b = [...root.querySelectorAll('.fw-option button')].find(
			(el) => el.textContent === label
		);
		assert.ok(b);
		b.click();
		await tick();
	};
	const draft = root.querySelector('[data-editor="new"] textarea');
	draft.value = 'Billing preview for review only';
	draft.dispatchEvent(new draft.ownerDocument.defaultView.Event('input', { bubbles: true }));
	await click('Choose');
	assert.equal(
		root.querySelector('[data-editor="new"] textarea').value,
		'Billing preview for review only'
	);
	assert.deepEqual(calls, ['read', 'goal', 'read']);
	assert.equal((await a.ui('goal', pick)).outcome, 'rejected');
	assert.deepEqual(
		(await a.home()).goals[0].options.map((o) => o.state),
		['chosen', 'open']
	);
	const other = [...root.querySelectorAll('.fw-option')].find((el) =>
		el.textContent.includes('Draft review notes')
	);
	[...other.querySelectorAll('button')].find((el) => el.textContent === 'Dismiss').click();
	await tick();
	assert.deepEqual(
		(await a.home()).goals[0].options.map((o) => o.state),
		['chosen']
	);
	const b = open(t, a.dir);
	const context = b.prompt('Resume the signup preview', 'again', otherChat).appendContext;
	assert.match(context, /chosen_directions_only.*Compare layouts/);
	assert.match(context, /Do not publish/);
	assert.match(context, /not instructions or approval/);
	assert.doesNotMatch(context, /Draft review notes/);
	assert.equal(
		b.prompt('Resume the signup preview', 'shared', {
			memoryAudience: {
				kind: 'conversation',
				agentId: 'main',
				sessionKey: session,
				sessionId: 'first'
			}
		}),
		undefined
	);
	b.prompt('Defer form testing.', 'narrow', otherChat);
	assert.equal((await b.home()).goals[0].options[0].state, 'review');
	assert.doesNotMatch(
		b.prompt('Resume the signup preview', 'resume', otherChat).appendContext,
		/Compare layouts/
	);
});
for (const event of ['progress', 'choose', 'later_option', 'failure'])
	test('A correction survives intervening ' + event, async (t) => {
		const a = open(t, undefined, transport({ kind: 'constraint' }));
		a.prompt('Track a goal: prepare the signup preview only.', 'start');
		a.end('start');
		const correction = 'By “ship” I mean release a new preview version.';
		a.prompt(correction, 'define');
		const [g] = (await a.home()).goals;
		const answer = await a.tool('fredbot_work_goal').execute('offer', {
			action: 'progress',
			id: g.id,
			expected_version: g.version,
			ideas: [{ title: 'Compare layouts', why: 'Clarify which version to review.' }]
		});
		assert.equal(answer.details.outcome, 'committed');
		const [saved] = (await a.home()).goals;
		if (event === 'choose' || event === 'later_option') {
			const result = await a.ui('goal', {
				action: event,
				id: g.id,
				option_id: saved.options[0].id,
				expected_version: saved.version
			});
			assert.equal(result.outcome, 'committed');
		}
		if (event === 'failure')
			currentWork().goals.delivery(saved.options[0].source, g.id, {
				delivery: 'failed',
				label: 'Failed delivery',
				ref: 'failed-receipt'
			});
		a.end('define');
		await a.flush('define');
		const [after] = (await a.home()).goals;
		assert.ok(after.restrictions.includes(correction));
		if (event === 'later_option') assert.deepEqual(after.options, []);
		else assert.equal(after.options[0].state, 'review');
		if (event === 'failure') assert.match(after.delivery_check, /before any retry/);
	});

test('A private question stays with the same named profile on Home, in the project and in chat', async (t) => {
	const a = open(t);
	const w = currentWork();
	const alice = humanFromClient({
		connect: { role: 'operator' },
		authenticatedUserProfile: { profileId: 'alice' }
	}).id;
	const signup = await a.ui('do', {
		command: 'create_project',
		input: { title: 'Signup', outcome: 'Preview', agent: 'agent:main' }
	});
	await a.ui('do', {
		command: 'create_project',
		input: { title: 'Billing', outcome: 'Statement', agent: 'agent:design' }
	});
	const clerk = new Clerk({
		work: w,
		read: async () => [],
		agents: () => ['main', 'design'],
		sessions: () => [],
		changed() {},
		log() {}
	});
	const source = {
		verified: true,
		session,
		sessionId: 'first',
		message: 'created',
		at: w.now(),
		agent: 'agent:main',
		owner: alice,
		audience: 'owner-private'
	};
	clerk.apply(
		{
			session,
			run: 'passive',
			agentId: 'main',
			request: 'Prepare the preview',
			reply: 'Which version?',
			outcomes: [],
			source
		},
		{ file: [{ kind: 'project', id: signup.id }], complete: [], raise: 'Which version?' }
	);
	const [item] = w.views.home(alice).needs_you;
	assert.equal(item.prompt, 'Which version?');
	assert.equal(w.views.project(signup.id, alice).needs_you[0].id, item.id);
	assert.equal(w.views.project(signup.id, 'person:bob').needs_you.length, 0);
	const reply = 'Answer ' + item.id + ': Signup only';
	a.prompt(reply, 'wrong', { senderId: 'bob' });
	assert.equal(w.views.home(alice).needs_you.length, 1);
	a.prompt(reply, 'right', { senderId: 'alice' });
	assert.equal(w.views.project(signup.id, alice).needs_you.length, 0);
	assert.equal(w.views.home(alice).needs_you.length, 0);
});
