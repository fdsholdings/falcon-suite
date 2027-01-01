import type { Ctx } from '../app.js';
import type { HomePage } from '../types.js';
import type { GoalBoard, GoalChange } from '../../store/goals.js';
import { h, dayTime, dotted, who } from '../dom.js';
import { empty, section, sessionChip, itemLink } from '../parts.js';

type Item = GoalBoard['goals'][number];

const dirty = (e: Event) => {
	(e.currentTarget as HTMLElement).dataset.dirty = 'true';
};
const reset = (e: Event) => {
	delete (e.currentTarget as HTMLElement).dataset.dirty;
};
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
	const note = g?.previous_note ? field('Earlier note', g.previous_note) : null;
	const agent = h(
		'select',
		null,
		...c.agents.map((id) => h('option', { value: 'agent:' + id }, who('agent:' + id)))
	);
	const project = h(
		'select',
		null,
		h('option', { value: '' }, 'No project'),
		...c.projects.map((p) =>
			h('option', { value: p.id, selected: p.id === g?.project_id }, p.title)
		),
		g?.project_id && !c.projects.some((p) => p.id === g.project_id)
			? h('option', { value: g.project_id, selected: true }, 'Previously linked project')
			: null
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
					input: dirty,
					reset,
					submit: (e) => {
						e.preventDefault();
						void save({
							action: g ? 'revise' : 'create',
							...(!g ? { agent: agent.value } : {}),
							outcome: outcome.input.value,
							success: success.input.value,
							restrictions: restrictions.input.value,
							decision: decision.input.value,
							...(project.value !== undefined && project.value !== (g?.project_id ?? '')
								? { project_id: project.value }
								: {}),
							...(note ? { next: note.input.value.trim() } : {})
						});
					}
				}
			},
			!g ? h('label', null, 'Agent', agent) : null,
			h('label', null, 'Related project', project),
			outcome.el,
			success.el,
			restrictions.el,
			decision.el,
			note?.el,
			h('button', { type: 'submit' }, g ? 'Save revision' : 'Create goal'),
			h('button', { type: 'reset' }, 'Discard edits')
		)
	);
	if (!g) return h('div', { class: 'fw-goal-controls', 'data-editor': 'new' }, editor, alert);
	const evidence = field('Evidence for this condition', '', true);
	const receipt =
		g.delivery && g.delivery !== 'confirmed'
			? field('Independent delivery receipt', '', true)
			: null;
	return h(
		'div',
		{ class: 'fw-goal-controls', 'data-editor': g.id },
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
								input: dirty,
								reset,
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
						h('button', { type: 'submit' }, 'Verify and finish'),
						h('button', { type: 'reset' }, 'Discard edits')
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
		g.previous_note ? h('p', null, h('strong', null, 'Earlier note: '), g.previous_note) : null,
		g.delivery_check ? h('p', { class: 'fw-waiting' }, g.delivery_check) : null,
		g.evidence.length ? h('p', null, h('strong', null, 'Latest: '), g.evidence.at(-1)) : null,
		g.options
			.filter((o) => o.state === 'chosen')
			.map((o) => h('p', null, h('strong', null, 'Chosen: '), o.title)),
		g.options.some((o) => o.state === 'open')
			? h(
					'p',
					{ class: 'fw-meta' },
					'Available ideas: ' + g.options.filter((o) => o.state === 'open').length
				)
			: null,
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

function optionCard(c: Ctx, g: Item, o: Item['options'][number]) {
	const alert = h('p', { role: 'alert', class: 'fw-error' });
	const action = (label: string, action: GoalChange['action']) =>
		h(
			'button',
			{
				type: 'button',
				on: {
					click: async () => {
						try {
							await c.change({ id: g.id, expected_version: g.version, action, option_id: o.id });
						} catch (e) {
							alert.textContent = (e as Error).message;
						}
					}
				}
			},
			label
		);
	const chosen = o.state === 'chosen';
	const review = o.state === 'review';
	const project = c.projects.find((p) => p.id === g.project_id);
	return h(
		'article',
		{ class: 'fw-card fw-option', 'data-option': o.id },
		h('p', { class: 'fw-meta' }, dotted(project?.title, cardSummary(g).title, who(o.by))),
		h('h4', { class: 'fw-card-title' }, o.title),
		h('p', null, o.why),
		cardSummary(g).restrictions.map((r) => h('p', { class: 'fw-waiting' }, r)),
		review
			? h('p', { class: 'fw-waiting' }, 'On hold. Review changes before choosing again.')
			: null,
		g.delivery_check ? h('p', { class: 'fw-waiting' }, g.delivery_check) : null,
		h(
			'div',
			{ class: 'fw-meta' },
			sessionChip(c, o.source.session, o.source.at),
			!chosen ? ' · Expires ' + dayTime(o.expires) : null
		),
		h(
			'div',
			{ class: 'fw-goal-controls' },
			chosen
				? action('Undo choice', 'put_back')
				: !g.delivery_check
					? action(review ? 'Choose again' : 'Choose', 'choose')
					: null,
			!chosen ? action('Later (1 day)', 'later_option') : null,
			action('Dismiss', 'dismiss_option'),
			alert
		)
	);
}

export function briefing(c: Ctx, d: HomePage) {
	const projects = [...d.board.moving, ...d.board.waiting].filter((x) => x.kind === 'project');
	const local = { ...c, owner: d.owner, agents: d.agents, projects };
	const pending = d.goals.filter((g) => g.decision || g.delivery_check);
	const options = d.goals.flatMap((g) => g.options.map((o) => ({ g, o })));
	const open = options.filter(({ o }) => o.state === 'open');
	const held = options.filter(({ o }) => o.state === 'review');
	const chosen = options.filter(({ o }) => o.state === 'chosen');
	const linked = (id: string) => d.goals.filter((g) => g.project_id === id);
	const loose = d.goals.filter((g) => !projects.some((p) => p.id === g.project_id));
	const focus = (g: Item) =>
		h(
			'button',
			{
				type: 'button',
				on: {
					click: (e) => {
						const el = (e.currentTarget as Element)
							.closest('.fw-home')
							?.querySelector<HTMLElement>('[data-goal-id="' + g.id + '"]');
						el?.scrollIntoView({ block: 'center' });
						el?.focus();
					}
				}
			},
			cardSummary(g).title
		);
	const show = ({ g, o }: (typeof options)[number]) => optionCard(local, g, o);
	return {
		pending: pending.map((g) =>
			h(
				'article',
				{ class: 'fw-need' },
				h(
					'div',
					{ class: 'fw-meta' },
					dotted(projects.find((p) => p.id === g.project_id)?.title, who(g.agent))
				),
				focus(g),
				g.decision ? h('p', null, g.decision) : null,
				g.delivery_check ? h('p', null, g.delivery_check) : null
			)
		),
		linked: (id: string) => linked(id).map((g) => card(local, g)),
		loose: loose.map((g) => card(local, g)),
		newGoal: controls(local),
		choices: section(
			'What could we do?',
			open.length + d.suggestions.length,
			{ dot: 'accent' },
			h(
				'p',
				{ class: 'fw-meta' },
				'Choose a direction or track a new suggestion. Neither starts work or gives permission to act.'
			),
			open.map(show),
			d.suggestions.length ? h('h3', null, 'Suggestions to track') : null,
			d.suggestions.map((g) => card(local, g)),
			!open.length && !d.suggestions.length ? empty('No open suggestions.') : null,
			held.length
				? h('details', null, h('summary', null, 'On hold · ' + held.length), held.map(show))
				: null
		),
		chosen: chosen.length
			? section(
					'Your choices',
					chosen.length,
					{},
					h('p', { class: 'fw-meta' }, 'Saved for discussion. No action approved.'),
					chosen.map(show)
				)
			: null,
		history: ['Finished and cancelled', 'Dismissed suggestions'].map((label, i) => {
			const list = d.past.filter((g) => (g.stage === 'dismissed') === (i === 1));
			return list.length
				? h(
						'details',
						null,
						h('summary', null, label),
						list.map((g) => card(local, g))
					)
				: null;
		})
	};
}
