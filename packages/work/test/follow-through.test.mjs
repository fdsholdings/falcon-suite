// Recorded model responses to anonymized replay prompts. No outbound channel or live provider.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import plugin from '../dist/index.js';
import { currentWork, resetWork } from '../dist/plugin/runtime.js';
import { humanFromClient } from '../dist/plugin/identity.js';
import { reviewPrompt } from '../dist/review.js';
const cases = [
	[
		'Please deliver the shared report.',
		'The public export is a snapshot. Automatic refresh runs only in the private workspace.',
		'Here’s the public report. It shows today’s figures.',
		{
			basis: 'Please deliver the shared report.',
			omission: {
				evidence:
					'The public export is a snapshot. Automatic refresh runs only in the private workspace.',
				impact:
					"I left out that the shared report won't refresh automatically. Readers could rely on outdated figures.",
				unknown: 'Whether or when the public report will be updated.'
			}
		}
	],
	[
		'Please deliver the shared report.',
		'The public export is a snapshot. Automatic refresh runs only in the private workspace.',
		'The public export is a snapshot. Automatic refresh runs only in the private workspace.',
		{}
	],
	[
		'I keep switching the fan on to circulate air and then forgetting it’s running.',
		'Manual fan controls are available.',
		'You can turn it off with the thermostat’s fan switch.',
		{
			basis: 'I keep switching the fan on to circulate air and then forgetting it’s running.',
			ideas: [
				'Offer a timed fan boost that automatically returns to normal operation after 30 minutes, so air circulates without needing to remember to switch it off.'
			]
		}
	],
	['What time is the appointment?', 'Calendar: appointment at 2 PM.', '2 PM.', {}]
];
function replay(t) {
	const stateDir = mkdtempSync(join(tmpdir(), 'follow-'));
	const hooks = {},
		notices = [],
		actions = {},
		services = [],
		pending = [];
	const entry = { sessionId: 'sid', chatType: 'direct' };
	const generation = {
		sessionKey: 'agent:a:dashboard:private',
		agentId: 'a',
		sessionId: 'sid',
		lifecycleRevision: '1'
	};
	let output;
	plugin.register({
		id: plugin.id,
		config: {},
		pluginConfig: {},
		logger: {},
		runtime: {
			agent: {
				session: { listSessionEntries: () => [{ sessionKey: generation.sessionKey, entry }] }
			},
			system: {
				captureSessionGeneration: async () => generation,
				postSessionNotice: async (args) => {
					notices.push(args);
					return { status: 'posted', delivered: false };
				}
			},
			subagent: {
				runForkedTurn: async (input) => {
					assert.deepEqual(input.tools, []);
					assert.equal(input.prompt, reviewPrompt);
					assert.equal(input.through.sessionId, 'sid');
					return {
						status: 'settled',
						value: await input.onSettled({
							ok: true,
							source: generation,
							text: JSON.stringify(output)
						})
					};
				}
			}
		},
		lifecycle: { runInBackgroundContext: (fn) => pending.push(fn()) },
		registerTool() {},
		registerSessionAction: (a) => (actions[a.id] = a),
		session: { controls: { registerSessionAction: (a) => (actions[a.id] = a) } },
		registerService: (s) => services.push(s),
		on: (k, fn) => (hooks[k] = fn)
	});
	for (const s of services) s.start({ stateDir, gatewayEvents: { emit() {} } });
	t.after(() => {
		for (const s of services) s.stop?.();
		resetWork();
		rmSync(stateDir, { recursive: true, force: true });
	});
	function turn([request, tool, reply, result], runId = 'r') {
		output = result;
		const ctx = {
			...generation,
			runId,
			channel: 'webchat',
			trigger: 'user',
			senderId: 'owner',
			memoryAudience: { kind: 'owner-private', agentId: 'a' },
			inputProvenance: { kind: 'external_user' },
			completedTurn: { sessionId: 'sid', entryId: runId }
		};
		const msg = {
			role: 'user',
			content: request,
			idempotencyKey: runId + ':user',
			sender: { id: 'owner', identity: { type: 'profile', id: 'owner' } },
			senderIsOwner: true,
			provenance: ctx.inputProvenance
		};
		hooks.before_message_write({ message: msg }, ctx);
		hooks.before_prompt_build({ messages: [] }, ctx);
		hooks.agent_end(
			{
				success: true,
				messages: [
					msg,
					{ role: 'toolResult', content: tool },
					{ role: 'assistant', content: reply }
				]
			},
			ctx
		);
	}
	return {
		turn,
		entry,
		notices,
		drain: () => Promise.all(pending),
		view: () => currentWork().view('person:owner')
	};
}
test('An omitted limitation returns to the originating conversation once without another request', async (t) => {
	const r = replay(t);
	r.turn(cases[0]);
	await r.drain();
	r.turn(cases[0]);
	await r.drain();
	assert.equal(r.notices.length, 1);
	assert.match(r.notices[0].notice.text, /outdated/);
	assert.equal(r.notices[0].deliver, undefined);
	assert.equal(r.view().goals[0].notice, 'posted');
});
test('Already disclosed, unsupported or routine claims stay quiet', async (t) => {
	const r = replay(t);
	r.turn(cases[1]);
	await r.drain();
	r.turn(cases[3], '2');
	await r.drain();
	r.turn([cases[0][0], 'unrelated', ...cases[0].slice(2)], '3');
	await r.drain();
	assert.deepEqual(r.notices, []);
});
test('A brief exchange can prompt a timed fan idea without starting anything', async (t) => {
	const r = replay(t);
	r.turn(cases[2]);
	await r.drain();
	assert.match(r.notices[0].notice.text, /timed fan/);
	const w = currentWork(),
		n = r.view().goals[0];
	assert.equal(w.view('person:other').goals.length, 0);
	assert.equal(w.dismiss('person:other', n.id, n.ideas[0]), false);
	assert.equal(w.dismiss('person:owner', n.id, n.ideas[0]), true);
	r.turn(cases[2], 'again');
	await r.drain();
	assert.equal(r.notices.length, 1);
});
test('A replacement conversation cannot inherit a follow-up', async (t) => {
	const r = replay(t);
	r.turn(cases[0]);
	r.entry.sessionId = 'new';
	await r.drain();
	assert.deepEqual(r.notices, []);
});
test('A later rejection withdraws pending proposals even when the model returns late', async (t) => {
	const r = replay(t);
	r.turn(cases[2]);
	r.turn(['I reject it. Start over.', '', '', {}], '2');
	await r.drain();
	assert.deepEqual(r.notices, []);
	assert.deepEqual(r.view().suggestions, []);
	assert.ok(r.view().goals[0].restrictions.length);
});
test('A conflicting profile cannot become the legacy operator', () => {
	assert.equal(
		humanFromClient({
			authenticatedUserProfile: { profileId: 'a' },
			internal: { operatorRoleActor: { profileId: 'b' } }
		}),
		null
	);
});
