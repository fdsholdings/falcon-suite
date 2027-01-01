import { reviewStep } from '../../clerk/intent.js';
import type { Ctx } from '../app.js';
import type { HomePage } from '../types.js';
import type { GoalBoard, GoalChange } from '../../store/goals.js';
import { h, dayTime, dotted, who } from '../dom.js';
import { empty, section, sessionChip, itemLink } from '../parts.js';

type Item = GoalBoard['goals'][number];

const field = (label: string, value = '', required = false) => {
	const input = h('textarea', { rows: 2, required, maxLength: 2000 }, value);
	return { input, el: h('label', null, label, input) };
};

function controls(c: Ctx, g?: Item) {
	const alert = h('p', { role: 'alert', class: 'fw-error' });
	const save = async (i: GoalChange) => {
		alert.textContent = '';
		// The form is replaced when the board refreshes. Keep the mounted page, not the old card.
		const page = alert.closest('.fw-page');
		try {
			await c.change({ ...i, ...(g ? { id: g.id, expected_version: g.version } : {}) });
			if (
				!page?.isConnected ||
				c.signal.aborted ||
				(i.action !== 'create' && i.action !== 'revise')
			)
				return;

			// A new private outcome is unique for its agent. Revisions can change the title.
			const titles = page.querySelectorAll<HTMLElement>('[data-goal-id]');
			const title = Array.from(titles).find((node) =>
				g
					? node.dataset.goalId === g.id
					: node.dataset.goalAgent === i.agent && node.dataset.goalOutcome === i.outcome?.trim()
			);
			title?.closest('article')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
			title?.focus();
		} catch (e) {
			alert.textContent = (e as Error).message;
		}
	};
	const action = (name: string, a: GoalChange['action']) =>
		h('button', { type: 'button', on: { click: () => void save({ action: a }) } }, name);
	if (g?.stage === 'suggested')
		return h(
			'div',
			{ class: 'fw-goal-controls' },
			action('Track', 'track'),
			action('Later (1 day)', 'later'),
			action('Dismiss', 'dismiss'),
			alert
		);
	const outcome = field('Outcome', g?.outcome, true);
	const success = field('Success condition', g?.success, true);
	const restrictions = field('Restrictions (one per line)', g?.restrictions.join('\n'));
	restrictions.input.maxLength = 8000;
	const decision = field('Decision needed (clear once resolved)', g?.decision);
	const next = field('Next safe step', g?.next);
	const agent = h(
		'select',
		null,
		...c.agents.map((id) => h('option', { value: 'agent:' + id }, who('agent:' + id)))
	);
	const project = h(
		'select',
		null,
		h('option', { value: '' }, 'No project'),
		...c.projects.map((p) => h('option', { value: p.id }, p.title))
	);
	const editor = h(
		'details',
		null,
		h('summary', null, g ? 'Revise' : 'New goal'),
		h(
			'form',
			{
				class: 'fw-goal-form',
				on: {
					submit: (e) => {
						e.preventDefault();
						void save({
							action: g ? 'revise' : 'create',
							...(!g
								? { agent: agent.value, ...(project.value ? { project_id: project.value } : {}) }
								: {}),
							outcome: outcome.input.value,
							success: success.input.value,
							restrictions: restrictions.input.value,
							decision: decision.input.value,
							...(g || next.input.value ? { next: next.input.value.trim() || reviewStep } : {})
						});
					}
				}
			},
			!g ? h('label', null, 'Agent', agent) : null,
			!g ? h('label', null, 'Related project', project) : null,
			outcome.el,
			success.el,
			restrictions.el,
			decision.el,
			next.el,
			h('button', { type: 'submit' }, g ? 'Save revision' : 'Create goal')
		)
	);
	if (!g) return h('div', { class: 'fw-goal-controls' }, editor, alert);
	const evidence = field('Evidence for this condition', '', true);
	const receipt =
		g.delivery && g.delivery !== 'confirmed'
			? field('Independent delivery receipt', '', true)
			: null;
	return h(
		'div',
		{ class: 'fw-goal-controls' },
		editor,
		h(
			'details',
			null,
			h('summary', null, 'Finish'),
			g.decision
				? h('p', null, 'Resolve the decision and save a revision first.')
				: h(
						'form',
						{
							class: 'fw-goal-form',
							on: {
								submit: (e) => {
									e.preventDefault();
									void save({
										action: 'finish',
										checked_success: g.success,
										evidence: evidence.input.value,
										...(receipt ? { receipt: receipt.input.value } : {})
									});
								}
							}
						},
						h('p', null, 'Confirm: ', g.success),
						evidence.el,
						receipt?.el,
						h('button', { type: 'submit' }, 'Verify and finish')
					)
		),
		h(
			'details',
			null,
			h('summary', null, 'Cancel goal'),
			h('p', null, 'End tracking. This does not stop a running session.'),
			action('Confirm cancellation', 'cancel')
		),
		alert
	);
}

// The recorded request can fill all three fields. Only shorten the presentation:
// keep the original for editing, confirmation and matching a newly created goal.
function cardSummary(g: Item) {
	const wording = (s: string) =>
		s.replace(/^(?:please )?track (?:a |this )?(?:goal|outcome):\s*/i, '') || s;
	const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
	const outcome = wording(g.outcome);
	// Creation may store multiple lines together; revisions store one per entry.
	const rules = g.restrictions
		.flatMap((rule) => rule.split('\n'))
		.map((line) => wording(line.trim()))
		.filter(Boolean);
	// Keep “only” in the heading. Move the rest out of it only when the full
	// request is also present in the restrictions below.
	const heading = rules.includes(outcome) ? outcome.split(/(?<=\bonly)[.;]\s+/i, 1)[0] : outcome;
	const title = sentence(heading.replace(/\.$/, '') || heading);
	const restrictions = new Set<string>();
	for (const rule of rules) {
		const line = sentence(rule);
		if (line === title || line === title + '.') continue;
		const tail = line.slice(title.length);
		// Only remove a complete, repeated opening clause, never a partial match.
		restrictions.add(
			line.startsWith(title) && /^[.;]\s+\S/.test(tail) ? sentence(tail.slice(1).trim()) : line
		);
	}
	return { title, restrictions: [...restrictions], sameSuccess: wording(g.success) === outcome };
}

function card(c: Ctx, g: Item) {
	const suggested = g.stage === 'suggested';
	const active = g.stage === 'active';
	const source = g.source;
	const { title, restrictions, sameSuccess } = cardSummary(g);
	return h(
		'article',
		{ class: 'fw-card fw-goal' },
		h(
			'p',
			{ class: 'fw-meta' },
			dotted(
				suggested ? g.kind : g.stage,
				who(g.owner, c.owner),
				who(g.agent),
				g.audience === 'owner-private' ? 'Private' : 'This conversation only',
				suggested ? 'Expires ' + dayTime(g.expires) : null
			)
		),
		h(
			'h3',
			{
				class: 'fw-card-title',
				tabIndex: active ? -1 : undefined,
				'data-goal-id': active ? g.id : undefined,
				'data-goal-outcome': active ? g.outcome : undefined,
				'data-goal-agent': active && g.audience === 'owner-private' ? g.agent : undefined
			},
			title
		),
		g.reason ? h('p', null, h('strong', null, 'Why: '), g.reason) : null,
		(!suggested || g.reason) && !sameSuccess
			? h('p', null, h('strong', null, 'Success: '), g.success)
			: null,
		restrictions.length
			? h(
					'div',
					null,
					h('strong', null, 'Restrictions'),
					restrictions.map((rule) => h('p', null, rule))
				)
			: null,
		g.decision
			? h('p', { class: 'fw-waiting' }, h('strong', null, 'Decision: '), g.decision)
			: null,
		g.delivery
			? h(
					'p',
					{ class: g.delivery === 'confirmed' ? 'fw-meta' : 'fw-waiting' },
					'Delivery: ',
					g.delivery,
					g.receipt ? ' · ' + g.receipt : null
				)
			: null,
		g.stage === 'dismissed'
			? null
			: h(
					'p',
					null,
					h('strong', null, 'Next: '),
					suggested && !g.reason ? 'Choose whether to track. No action is approved.' : g.next
				),
		h(
			'p',
			{ class: 'fw-meta' },
			dotted(
				g.last.change,
				dayTime(g.last.at),
				g.project_id
					? itemLink(c, { kind: 'project', id: g.project_id, title: 'View project' })
					: null
			)
		),
		source ? sessionChip(c, source.session, source.at) : null,
		h(
			'details',
			null,
			h('summary', null, 'Evidence and history'),
			g.evidence.length
				? h(
						'ul',
						null,
						g.evidence.map((x) => h('li', null, x))
					)
				: empty('No evidence yet.'),
			h(
				'details',
				null,
				h('summary', null, 'Original wording'),
				h('p', null, h('strong', null, 'Outcome: '), g.outcome),
				h('p', null, h('strong', null, 'Success: '), g.success),
				g.restrictions.length
					? h(
							'ul',
							null,
							g.restrictions.map((rule) => h('li', null, rule))
						)
					: null
			),
			h(
				'ol',
				null,
				g.history.map((event) =>
					h(
						'li',
						null,
						dotted(dayTime(event.at), who(event.by, c.owner), event.change, event.detail),
						event.source
							? h(
									'p',
									{ class: 'fw-meta' },
									sessionChip(c, event.source.session, event.source.at),
									' · ',
									event.source.message
								)
							: null
					)
				)
			)
		),
		active || suggested ? controls(c, g) : null
	);
}

export function goalSections(c: Ctx, d: HomePage) {
	const past = d.past.filter((g) => g.stage !== 'dismissed');
	const dismissed = d.past.filter((g) => g.stage === 'dismissed');
	const local = {
		...c,
		owner: d.owner,
		agents: d.agents,
		projects: [...d.board.moving, ...d.board.waiting].filter((x) => x.kind === 'project')
	};
	return [
		section(
			'Goals',
			d.goals.length,
			{ dot: 'accent' },
			h(
				'p',
				{ class: 'fw-meta' },
				'Track outcomes across conversations. “This conversation” is OpenClaw’s session goal; Work never starts or resumes it.'
			),
			d.coverage ? h('p', { class: 'fw-banner', role: 'status' }, d.coverage) : null,
			controls(local),
			d.goals.length ? d.goals.map((g) => card(local, g)) : empty('No active goals.'),
			past.length
				? h(
						'details',
						null,
						h('summary', null, 'Finished and cancelled'),
						past.map((g) => card(local, g))
					)
				: null
		),
		section(
			'Suggestions',
			d.suggestions.length,
			{ dot: 'muted' },
			h(
				'p',
				{ class: 'fw-meta' },
				'Tracking never approves an action. Later hides an idea for a day without extending its expiry.'
			),
			d.suggestions.length
				? d.suggestions.map((g) => card(local, g))
				: empty('No open suggestions.'),
			dismissed.length
				? h(
						'details',
						null,
						h('summary', null, 'Dismissed suggestions'),
						dismissed.map((g) => card(local, g))
					)
				: null
		)
	];
}
