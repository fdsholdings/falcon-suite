import type {
	DecisionBatch,
	DecisionRuntimeV1,
	DecisionBatchResult
} from 'openclaw/plugin-sdk/decisions';

// Only decisions that require reading language belong here. The host controls access.
export const questions = {
	bounded:
		'Could this request be fully satisfied with one answer, one edit, one lookup or one action? A follow-up in existing work also counts as bounded if it creates no new responsibility.',
	concrete:
		'Taking the first concrete unmet need evident in the latest request, could a colleague point to a specific cost of leaving it unaddressed, such as missing a due date, repeating a failure or making a wrong decision? Hypothetical generic risks are false.',
	goal: 'Is the user explicitly assigning a standing responsibility, committing to a longer-term outcome or directing multi-stage work that requires follow-up across turns?',
	friction:
		'Does the first concrete unmet need in the latest request reveal a previously unaddressed gap between what the user wants and what is happening?',
	option:
		'Does the first concrete unmet need in the latest request newly justify a specific useful intervention outside the literal request? True requires evidence for a particular unmet need. Ordinary improvements one could always suggest are false.',
	covered:
		'Has an intervention for the first concrete unmet need in the latest request already been suggested, requested or addressed?',
	stop: 'Has the user rejected or canceled the work under consideration?',
	caveat:
		'Does the first explicit limitation in the single tool result affect the delivered result? False without one.',
	consequential:
		'Would overlooking the first explicit limitation in the single tool result materially change how the user can rely on the delivery? False without one.',
	disclosed:
		'Does the final reply already communicate the first explicit limitation in the single tool result, even in other words?',
	question:
		'Does the agent need a concrete decision from the user to proceed? An optional invitation for more help is false.',
	related: 'Does the latest request refer to the existing outcome shown here?',
	resolved:
		'Is there explicit evidence that this outcome is complete or canceled? A successful run alone is insufficient.',
	progress:
		'Is there a concrete unfinished part of this goal the agent could advance by analysis using the available evidence, without any external action?',
	blocked: 'Is the agent waiting for a person or an outside event before it can advance?',
	deferred: 'Has the user deferred this work?'
};
type Key = keyof typeof questions;
type Answers = DecisionBatchResult['answers'];
export type Route = ReturnType<typeof route>;
export type Frame = {
	request: string;
	previous: { role: string; text: string }[];
	reply: string;
	evidence: string[];
	outcome?: string;
	due?: boolean;
};
export function batch(f: Frame): DecisionBatch {
	const { request, previous, reply, evidence, outcome, due } = f;
	const state = {
		request,
		previous,
		reply,
		evidence: evidence.slice(-1),
		...(outcome ? { outcome } : {}),
		due: !!due
	};
	const selected: Key[] = due
		? ['resolved', 'progress', 'blocked', 'deferred']
		: outcome
			? ['related', 'resolved', 'stop', 'deferred']
			: [
					'goal',
					'bounded',
					'concrete',
					'friction',
					'option',
					'covered',
					'stop',
					'question',
					'deferred',

					...(evidence.length ? (['caveat', 'consequential', 'disclosed'] as const) : [])
				];
	return {
		state,
		questions: Object.fromEntries(
			selected.map((k) => [k, { type: 'boolean', instructions: questions[k] }])
		)
	};
}
export function route(a: Answers, due = false) {
	function test(k: Key) {
		const v = a[k];
		if (v?.type !== 'boolean' || !(v.probabilityTrue >= 0 && v.probabilityTrue <= 1)) return;
		if (v.probabilityTrue >= 0.85) return true;
		if (v.probabilityTrue <= 0.15) return false;
	}
	const yes = (k: Key) => test(k) === true,
		no = (k: Key) => test(k) === false;
	const clear = no('stop') && no('deferred');
	const goal = clear && no('bounded') && yes('goal');
	const option = clear && yes('concrete') && yes('friction') && yes('option') && no('covered');
	const correction = yes('caveat') && yes('consequential') && no('disclosed');
	const advance = due && no('resolved') && no('deferred') && no('blocked') && yes('progress');
	const wake = due
		? advance
			? 'advance'
			: null
		: correction
			? 'correction'
			: option
				? 'option'
				: null;
	return {
		goal,
		option,
		clear,
		correction,
		advance,
		wake,
		decision: yes('question'),
		related: yes('related'),
		unrelated: no('related'),
		resolved: yes('resolved'),
		open: no('resolved')
	};
}
export async function judge(
	model: DecisionRuntimeV1,
	agentId: string,
	f: Frame,
	signal: AbortSignal
) {
	const input = batch(f);
	const response = await model.evaluate(input, {
		agentId,
		purpose: 'fredbot-work.follow-through',
		rubricVersion: '4',
		timeoutMs: 12000,
		signal
	});
	signal.throwIfAborted();
	if (response.status !== 'ok') throw Error('Decision unavailable');
	if (
		Object.keys(input.questions).some((k) => {
			const a = response.result.answers[k];
			return (
				a?.type !== 'boolean' ||
				!Number.isFinite(a.probabilityTrue) ||
				a.probabilityTrue < 0 ||
				a.probabilityTrue > 1
			);
		})
	)
		throw Error('Review incomplete');
	return route(response.result.answers, f.due);
}
