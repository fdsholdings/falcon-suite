import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Follow } from '../dist/follow.js';
import { route } from '../dist/decision.js';
import plugin from '../dist/index.js';
const source = {
	owner: 'person:owner',
	agent: 'agent:a',
	session: 'agent:a:dashboard:private',
	sessionId: 'sid',
	message: 'r:user',
	at: '2027-01-01T08:00:00Z',
	audience: 'owner-private',
	verified: true
};
const anchor = { sessionId: 'sid', entryId: 'end' };
const frame = {
	request: 'Prepare a signup preview for review.',
	reply: 'Here is the preview.',
	previous: [],
	evidence: ['This snapshot does not refresh.']
};
const limitation = 'This snapshot does not refresh.';
function scenario(t, mode = 'active', legacy = false) {
	const dir = mkdtempSync(join(tmpdir(), 'work-review-'));
	if (legacy) {
		mkdirSync(join(dir, 'falcon-work'));
		writeFileSync(join(dir, 'falcon-work/work.db'), 'sentinel');
	}
	let clock = Date.now();
	const f = {
		clock: () => clock,
		dir,
		advance: () => (clock += 86400001),
		yes: [],
		calls: [],
		posts: [],
		draft: {
			quote: limitation,
			text: 'The preview is a snapshot. Refresh it manually.',
			interrupt: true
		},
		generation: { sessionKey: source.session, agentId: 'a', sessionId: 'sid', lifecycleRevision: 1 }
	};
	const runtime = {
		agent: {
			session: { getSessionEntryAsync: async () => ({ sessionId: 'sid', chatType: 'direct' }) }
		},
		system: {
			captureSessionGeneration: async ({ sessionKey }) => ({ ...f.generation, sessionKey }),
			postSessionNotice: async (p) => {
				f.posts.push(p);
				return { status: 'posted' };
			}
		},
		decisions: {
			evaluate: async (batch, options) => {
				assert.equal(options.agentId, 'a');
				return {
					status: 'ok',
					result: {
						answers: Object.fromEntries(
							Object.keys(batch.questions).map((k) => [
								k,
								{ type: 'boolean', probabilityTrue: f.yes.includes(k) ? 0.96 : 0.04 }
							])
						)
					}
				};
			}
		},
		subagent: {
			runForkedTurn: async (p) => {
				f.calls.push(p);
				assert.deepEqual(p.tools, []);
				return {
					status: 'settled',
					value: await p.onSettled({
						ok: true,
						source: f.generation,
						text: JSON.stringify(f.draft)
					})
				};
			}
		}
	};
	f.runtime = runtime;
	const open = (selected = mode) => new Follow(dir, selected, runtime, () => {}, f.clock);
	f.work = open();
	f.restart = (selected) => {
		f.work.close();
		f.work = open(selected);
	};
	f.turn = async (s = source, input = frame) => {
		const rev = f.work.begin(s);
		if (rev) await f.work.finish(s, rev, input, anchor);
	};
	t.after(() => {
		f.work.close();
		rmSync(dir, { recursive: true, force: true });
	});
	return f;
}
test('A material omission returns to the original private chat once, with no later message', async (t) => {
	const f = scenario(t);
	const services = [],
		hooks = {},
		pending = [];
	const record = (s) => services.push(s);
	plugin.register({
		id: plugin.id,
		config: {},
		pluginConfig: { mode: 'active' },
		logger: {},
		runtime: f.runtime,
		lifecycle: { runInBackgroundContext: (fn) => pending.push(fn()) },
		registerService: record,
		on: (k, v) => (hooks[k] = v),
		registerTool() {},
		registerSessionAction() {},
		session: { controls: { registerSessionAction() {} } }
	});
	for (const s of services) await s.start({ stateDir: f.dir, gatewayEvents: { emit() {} } });
	t.after(() => services.forEach((s) => s.stop?.()));
	f.yes = ['caveat', 'consequential'];
	f.draft.interrupt = false;
	const ctx = {
		...f.generation,
		runId: 'r',
		trigger: 'user',
		channel: 'webchat',
		memoryAudience: { kind: 'owner-private', agentId: 'a' },
		senderId: 'owner',
		inputProvenance: { kind: 'external_user' },
		completedTurn: anchor
	};
	const message = {
		role: 'user',
		content: frame.request,
		idempotencyKey: 'r:user',
		sender: { id: 'owner', identity: { id: 'owner', type: 'profile' } },
		senderIsOwner: true,
		provenance: ctx.inputProvenance
	};
	for (const run of [
		ctx,
		ctx,
		{ ...ctx, sessionKey: 'agent:a:incognito:private' },
		{ ...ctx, memoryAudience: { kind: 'conversation' } }
	]) {
		hooks.before_message_write({ message }, run);
		hooks.before_prompt_build({ messages: [] }, run);
		hooks.agent_end(
			{
				success: true,
				messages: [
					message,
					{ role: 'toolResult', content: limitation },
					{ role: 'assistant', content: frame.reply }
				]
			},
			run
		);
		await Promise.all(pending);
	}
	assert.equal(f.posts.length, 1);
	assert.equal(f.posts[0].generation.sessionKey, source.session);
	assert.match(f.posts[0].notice.text, /Refresh/);
	// An optional draft cannot force a notice. It is available for the next turn.
	f.yes = ['friction', 'option', 'concrete'];
	f.draft = {
		quote: 'fan keeps running',
		text: 'Would a timed fan control help?',
		interrupt: true
	};
	const fan = { ...message, content: 'The fan keeps running.', idempotencyKey: 'fan:user' };
	const turn = { ...ctx, runId: 'fan' };
	hooks.before_message_write({ message: fan }, turn);
	hooks.before_prompt_build({ messages: [] }, turn);
	hooks.agent_end(
		{ success: true, messages: [fan, { role: 'assistant', content: 'The switch is manual.' }] },
		turn
	);
	await Promise.all(pending);
	assert.equal(f.posts.length, 1);
	const next = { ...ctx, runId: 'retry' };
	hooks.before_message_write(
		{ message: { ...message, content: 'What else?', idempotencyKey: 'retry:user' } },
		next
	);
	assert.match(
		hooks.before_prompt_build({ messages: [] }, next).appendContext,
		/timed fan control/
	);
});
test('Already disclosed, unavailable, uncertain or unsupported evidence cannot produce a correction', async (t) => {
	const f = scenario(t);
	f.yes = ['caveat', 'consequential', 'disclosed'];
	await f.turn();
	assert.equal(f.calls.length, 0);
	assert.equal(route({ caveat: { type: 'boolean', probabilityTrue: 0.5 } }).wake, null);
	f.yes = ['caveat', 'consequential'];
	await f.turn({ ...source, message: 'second' }, { ...frame, evidence: ['unrelated'] });
	assert.equal(f.posts.length, 0);
	f.runtime.decisions.evaluate = async () => ({ status: 'unavailable' });
	await f.turn({ ...source, message: 'third' });
	assert.match(f.work.view(source.owner)[0].status, /incomplete/);
});
test('A fan suggestion grants no authority. Shadow runs no fork. A dismissal stays scoped.', async (t) => {
	for (const mode of ['shadow', 'active']) {
		const f = scenario(t, mode);
		f.yes = ['friction', 'option', 'concrete'];
		f.draft = {
			quote: 'fan keeps running',
			text: 'Could a timed fan control help?',
			interrupt: false
		};
		await f.turn(source, {
			...frame,
			request: 'The fan keeps running.',
			reply: 'It has a manual switch.'
		});
		assert.equal(f.calls.length, mode === 'active' ? 1 : 0);
		assert.equal(f.posts.length, 0);
		if (mode === 'active') {
			const [item] = f.work.view(source.owner);
			assert.equal(item.goal, undefined);
			assert.ok(item.idea);
			const restricted = (id) => id !== 'a';
			assert.deepEqual(f.work.view(source.owner, undefined, restricted), []);
			assert.equal(f.work.dismiss(source.owner, item.id, restricted), false);
			assert.equal(f.work.dismiss('other', item.id), false);
			assert.ok(f.work.dismiss(source.owner, item.id));
			assert.equal(f.work.view(source.owner).length, 0);
		}
	}
});
test('A quiet ongoing goal receives one bounded draft after restart. A later deferral cancels it across chats.', async (t) => {
	for (const pause of [false, true]) {
		const f = scenario(t);
		f.yes = ['goal'];
		await f.turn(source, {
			...frame,
			request:
				'Keep improving the signup preview across multiple review rounds. Follow up on anything left open.'
		});
		assert.equal(f.calls.length, 0);
		f.restart();
		assert.match(f.work.context({ ...source, session: 'other' }), /signup/);
		assert.equal(f.work.context({ ...source, owner: 'another' }), undefined);
		if (pause) {
			f.yes = ['related', 'deferred'];
			await f.turn(
				{ ...source, session: 'agent:a:dashboard:b', message: 'pause' },
				{ ...frame, request: 'Defer the preview.' }
			);
		}
		f.advance();
		f.yes = ['progress'];
		f.draft = {
			quote: 'signup preview',
			text: 'Draft: Review the example signup before publishing.',
			interrupt: false
		};
		await f.work.tick();
		await f.work.tick();
		assert.equal(f.calls.length, pause ? 0 : 1);
		assert.equal(f.posts.length, 0);
		if (!pause) assert.match(f.work.view(source.owner)[0].update, /Draft:/);
	}
});
const signup = {
	...frame,
	request: 'Keep improving the signup experience across review rounds and follow up with a preview.'
};
test('A shadow deferral cannot be undone by an unrelated active exchange', async (t) => {
	const f = scenario(t);
	f.yes = ['goal'];
	await f.turn(source, signup);
	assert.ok(f.work.view(source.owner)[0].due);
	f.restart('shadow');
	f.yes = ['related', 'deferred'];
	await f.turn({ ...source, message: 'hold' }, { ...frame, request: 'Defer the preview.' });
	f.restart('active');
	f.yes = ['bounded'];
	await f.turn(
		{ ...source, message: 'new' },
		{ ...frame, request: 'How does this fan switch work?' }
	);
	f.advance();
	f.yes = ['progress'];
	await f.work.tick();
	assert.equal(f.calls.length, 0);
	const old = f.work.view(source.owner).find((n) => n.goal && !n.shadow);
	assert.equal(old.held, true);
	assert.equal(old.due, undefined);
});
test('A quiet signup goal survives eight later questions and surfaces an unavailable check', async (t) => {
	const f = scenario(t);
	f.yes = ['goal'];
	await f.turn(source, signup);
	f.yes = ['question', 'bounded'];
	for (let i = 0; i < 8; i++)
		await f.turn(
			{ ...source, message: 'q' + i },
			{
				...frame,
				request: 'Check the fan configuration.',
				reply: 'Which room should use the timer?'
			}
		);
	const goal = () => f.work.view(source.owner).find((x) => x.goal);
	assert.ok(goal().due);
	assert.ok(!goal().held);
	f.advance();
	f.runtime.decisions.evaluate = async () => ({ status: 'unavailable' });
	await f.work.tick();
	await f.work.tick();
	assert.match(goal().status, /unconfirmed/);
	assert.equal(f.calls.length, 0);
});
test('A quote from a different result cannot support an interruption', async (t) => {
	const f = scenario(t);
	const evaluate = f.runtime.decisions.evaluate;
	let checked;
	f.runtime.decisions.evaluate = async (batch, opt) => {
		checked = batch.state.evidence;
		return evaluate(batch, opt);
	};
	f.yes = ['caveat', 'consequential'];
	await f.turn(source, { ...frame, evidence: [limitation, 'This export requires a sign-in.'] });
	assert.deepEqual(checked, ['This export requires a sign-in.']);
	assert.equal(f.posts.length, 0);
});
test('An installation with old records has the same empty state as a clean installation', (t) => {
	for (const legacy of [false, true]) {
		const f = scenario(t, 'active', legacy);
		assert.deepEqual(f.work.view(source.owner), []);
		if (legacy) assert.equal(readFileSync(join(f.dir, 'falcon-work/work.db'), 'utf8'), 'sentinel');
	}
});
test('A retired installation grants no review permission and the new plugin defaults to off', async (t) => {
	const f = scenario(t, 'off', true);
	const hooks = {},
		services = [];
	plugin.register({
		id: plugin.id,
		config: {
			plugins: {
				entries: {
					'falcon-work': {
						enabled: true,
						config: { review: true },
						hooks: { allowConversationAccess: true }
					}
				}
			},
			tools: { allow: ['falcon_work_*'] }
		},
		pluginConfig: {},
		runtime: f.runtime,
		registerService: (s) => services.push(s),
		on: (key, fn) => (hooks[key] = fn),
		registerSessionAction() {},
		session: { controls: { registerSessionAction() {} } },
		registerTool() {}
	});
	const stateDir = join(f.dir, 'distinct');
	mkdirSync(stateDir);
	mkdirSync(join(stateDir, 'falcon-work'));
	writeFileSync(join(stateDir, 'falcon-work/work.db'), 'archive');
	for (const s of services) await s.start({ stateDir, gatewayEvents: { emit() {} } });
	const { existsSync } = await import('node:fs');
	assert.equal(existsSync(join(stateDir, 'fredbot-work')), false);
	for (const s of services) await s.stop?.();
	assert.equal(readFileSync(join(stateDir, 'falcon-work/work.db'), 'utf8'), 'archive');
});
