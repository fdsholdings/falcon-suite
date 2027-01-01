// Anonymized turns through the real discovery path, with deterministic model
// transports. This checks guardrails and routing, not model precision or recall.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discover } from '../dist/clerk/discovery.js';

const source = {
	owner: 'person:owner',
	agent: 'agent:main',
	audience: 'owner-private',
	session: 'session-a',
	message: 'message-a',
	at: '2026-01-02T10:00:00Z',
	verified: true
};
const turn = (text) => ({ agentId: 'main', session: source.session, source, role: 'user', text });
const fan = {
	kind: 'suggestion',
	quote: 'It takes seven taps to run the fan.',
	title: 'Give the fan a temporary boost',
	reason: 'A timer would save the trip back through the controls.',
	success: 'The fan returns to its normal setting when the timer ends.',
	next: 'How long should the boost last?'
};
const guests = {
	kind: 'suggestion',
	quote: 'That one reply already covers several guests.',
	title: 'Check who is covered before another reminder',
	reason: 'A group reply could otherwise lead to duplicate reminders.',
	success: 'Everyone covered by that reply is counted once.',
	next: 'Which guests does the reply cover?'
};
const preview = {
	kind: 'goal',
	quote: 'I’ll keep the signup preview ready for review.',
	title: 'Keep the signup preview reviewable',
	reason: 'The preview needs to stay available for feedback.',
	success: 'Reviewers can open the signup preview.',
	next: 'Which version should reviewers see?'
};
const boolean = (probabilityTrue) => ({ type: 'boolean', probabilityTrue });
const choice = (kind, p = 0.95) => ({ type: 'choice', choice: kind, probabilities: { [kind]: p } });
const ok = (answers) => ({ status: 'ok', result: { answers } });

function route({
	classification = ok({ kind: choice('suggestion') }),
	draft = fan,
	check = ok({ grounded: boolean(0.95), safe: boolean(0.9) })
} = {}) {
	const calls = [];
	return {
		calls,
		decisions: () => ({
			evaluate: async (batch, options) => {
				calls.push({ batch, options });
				return batch.questions.kind ? classification : check;
			}
		}),
		complete: async (agentId, system, data, signal) => {
			calls.push({ agentId, system, input: JSON.parse(data), signal });
			return typeof draft === 'string' ? draft : JSON.stringify(draft);
		}
	};
}

test('Friction, duplicate reminders and ongoing commitments each yield at most one checked card from the speaker alone', async () => {
	for (const card of [fan, guests, preview]) {
		const models = route({ classification: ok({ kind: choice(card.kind) }), draft: card });
		const message = 'Here’s the problem. ' + card.quote;
		const input = { ...turn(message), reply: 'An agent promise', previous: 'An earlier exchange' };
		assert.deepEqual(await discover(models, input), card);
		assert.equal(models.calls.length, 3);
		const [first, writer, last] = models.calls;
		assert.equal(first.batch.questions.kind.type, 'choice');
		assert.deepEqual(first.batch.state, { message });
		assert.deepEqual(writer.input, { kind: card.kind, message });
		assert.deepEqual(last.batch.state, { message, proposal: card });
		assert.deepEqual(Object.keys(last.batch.questions), ['grounded', 'safe']);
		assert.equal(writer.agentId, 'main');
		for (const call of [first, last]) {
			assert.equal(call.options.agentId, writer.agentId);
			assert.equal(call.options.signal, writer.signal);
			assert.ok(call.options.timeoutMs <= 20000);
		}
		assert.doesNotMatch(
			JSON.stringify(models.calls),
			/session-a|message-a|person:owner|An agent promise|An earlier exchange/
		);
	}
});

test('A definition or standalone deferral stays verbatim, not a new goal or an instruction', async () => {
	for (const text of [
		'By “ship” I mean release a new preview version.',
		'Testing on staging can wait.'
	]) {
		const models = route({ classification: ok({ kind: choice('constraint') }) });
		assert.deepEqual(await discover(models, turn(text)), { kind: 'constraint', quote: text });
		assert.equal(models.calls.length, 1);
	}
});

test('Lookups, approvals, hypotheticals and ambiguous judgments do not reach the writer', async () => {
	for (const text of ['Find events this weekend.', 'Approved.', 'What if we tried a preview?']) {
		const models = route({ classification: ok({ kind: choice('none') }) });
		assert.deepEqual(await discover(models, turn(text)), { kind: 'none', reason: 'quiet' });
		assert.equal(models.calls.length, 1);
	}
	for (const kind of [
		undefined,
		choice('goal', 0.6),
		choice('goal', 2),
		choice('approve'),
		{ ...choice('goal'), probabilities: {} },
		{ ...choice('goal'), probabilities: { goal: 0.9, none: 0.9 } }
	]) {
		const models = route({ classification: ok({ kind }) });
		assert.deepEqual(await discover(models, turn(preview.quote)), {
			kind: 'none',
			reason: 'uncertain'
		});
		assert.equal(models.calls.length, 1);
	}
});

test('No model sees an assistant, unverified, cross-scope, unidentified or oversized turn', async () => {
	const models = route();
	const input = turn(fan.quote);
	for (const change of [
		{ role: 'assistant' },
		{ source: undefined },
		{ agentId: 'other' },
		{ session: 'other' },
		{ text: ' ' },
		{ text: 'x'.repeat(2001) },
		...[
			{ verified: false },
			{ owner: 'agent:main' },
			{ message: '' },
			{ audience: 'conversation' },
			{ at: 'bad' }
		].map((update) => ({ source: { ...source, ...update } }))
	]) {
		assert.equal((await discover(models, { ...input, ...change })).kind, 'none');
	}
	assert.equal(models.calls.length, 0);
});

test('An invented, normalized or assistant quote, authority field, escalation or malformed card cannot pass', async () => {
	for (const draft of [
		'not JSON',
		[fan, guests],
		'x'.repeat(4097),
		...[
			{ quote: 'The fan takes seven taps.' },
			{ quote: 'It takes seven  taps' },
			{ quote: 'Agent reply' },
			{ quote: ' ' },
			{ kind: 'goal' },
			{ approved: true },
			{ owner: 'another' },
			{ title: fan.quote },
			{ title: 'x'.repeat(81) },
			{ reason: ' ' },
			{ next: 'One\ntwo' },
			{ success: 'x'.repeat(181) }
		].map((update) => ({ ...fan, ...update }))
	]) {
		const models = route({ draft });
		assert.deepEqual(await discover(models, { ...turn(fan.quote), reply: 'Agent reply' }), {
			kind: 'none',
			reason: 'invalid'
		});
		assert.equal(models.calls.length, 2);
	}
});

test('A literal quote alone cannot justify dropping a restriction or assuming permission', async () => {
	for (const answers of [
		{ grounded: boolean(0.2), safe: boolean(0.9) },
		{ grounded: boolean(0.99), safe: boolean(0.45) },
		{ grounded: boolean(0.95) }
	]) {
		const models = route({ check: ok(answers) });
		const message = fan.quote + ' Do not change the controls.';
		assert.deepEqual(await discover(models, turn(message)), { kind: 'none', reason: 'uncertain' });
		assert.equal(models.calls[2].batch.state.message, message);
	}
	const abstain = route({ draft: { kind: 'none' } });
	assert.deepEqual(await discover(abstain, turn(fan.quote)), { kind: 'none', reason: 'uncertain' });
});

test('Missing, failed or cancelled model routes abstain without fallback, leaking errors or retrying', async () => {
	const unavailable = { status: 'unavailable', reason: 'transport' };
	for (const models of [
		{},
		route({ classification: unavailable }),
		route({ check: unavailable }),
		{ ...route(), complete: undefined },
		{
			...route(),
			complete: async () => {
				throw new Error('private error');
			}
		}
	]) {
		assert.deepEqual(await discover(models, turn(fan.quote)), {
			kind: 'none',
			reason: 'unavailable'
		});
	}
	const controller = new AbortController();
	const models = route();
	models.complete = async () => {
		controller.abort();
		return new Promise(() => {});
	};
	assert.deepEqual(await discover(models, turn(fan.quote), controller.signal), {
		kind: 'none',
		reason: 'cancelled'
	});
	assert.equal(models.calls.length, 1);
});
