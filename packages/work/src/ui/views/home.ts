import { briefing } from './goals.js';
import type { Ctx } from '../app.js';
import { h, icon, ago, dayTime, dotted, who, count } from '../dom.js';
import {
	empty,
	happened,
	itemLink,
	kindChip,
	needsYou,
	pageTitle,
	searchField,
	section,
	KIND
} from '../parts.js';
import type { Card, DoneRow, HomePage } from '../types.js';

/** Home (spec §6): Needs you, Everything in motion, What happened since the last visit. */
export async function homeView(c: Ctx) {
	const d = await c.read<HomePage>({
		view: 'home',
		...(c.lastVisit ? { since: c.lastVisit } : {})
	});
	const brief = briefing(c, d);
	const active = [...d.board.moving, ...d.board.waiting].sort((a, b) =>
		b.last_activity.localeCompare(a.last_activity)
	);
	const since = d.since ?? c.lastVisit;
	const moved = new Set(d.happened.map((e) => e.item?.id).filter(Boolean)).size;
	const { done } = d.board;
	const catching = d.catching_up && !d.catching_up.done ? d.catching_up : null;

	return h(
		'div',
		{ class: 'fw-home' },
		h(
			'header',
			{ class: 'fw-home-head' },
			h(
				'div',
				null,
				h('h1', { class: 'fw-title' }, pageTitle()),
				h(
					'p',
					{ class: 'fw-meta' },
					dotted(
						count(active.length, 'effort'),
						count(d.goals.length, 'goal'),
						since ? 'Recent activity: ' + count(moved, 'effort') : null
					)
				)
			),
			searchField(c)
		),
		catching
			? h(
					'p',
					{ class: 'fw-banner', role: 'status' },
					`Catching up on your work: ${catching.read} of ${catching.total} sessions read. Coverage is incomplete until all sessions are processed.`
				)
			: null,
		d.coverage ? h('p', { class: 'fw-banner', role: 'status' }, d.coverage) : null,
		section(
			'Needs you',
			d.needs_you.length + brief.pending.length,
			{ dot: 'accent' },
			d.needs_you.length ? needsYou(c, d.needs_you) : null,
			brief.pending,
			!d.needs_you.length && !brief.pending.length ? empty('Nothing needs you.') : null
		),
		section(
			'What’s happening',
			null,
			{ dot: 'muted' },
			h(
				'p',
				{ class: 'fw-meta' },
				'Tracked work across agents. OpenClaw controls the goal for “This conversation”.'
			),
			brief.newGoal,
			active.map((x) =>
				h(
					'div',
					{ class: 'fw-effort' },
					card(c, x),
					x.kind === 'project' ? brief.linked(x.id) : null
				)
			),
			brief.loose.length ? h('h3', null, 'Other goals') : null,
			brief.loose,
			!active.length && !d.goals.length ? empty('No active work recorded.') : null
		),
		brief.chosen,
		brief.choices,
		brief.history,
		done.length
			? h(
					'details',
					null,
					h('summary', null, 'Done this week · ' + done.length),
					done.map((x) => doneRow(c, x))
				)
			: null,
		d.happened.length >= 30
			? h(
					'p',
					{ class: 'fw-meta' },
					'Showing the latest 30 entries. Open an item or search for older activity.'
				)
			: null,
		section(
			since ? `What happened since your last visit (${dayTime(since)})` : 'What happened recently',
			null,
			{ dot: 'muted' },
			d.happened.some((e) => e.summary)
				? happened(c, d.happened)
				: empty(since ? 'Nothing new since then.' : 'Nothing recorded yet.')
		)
	);
}

function card(c: Ctx, x: Card) {
	const t = x.tasks;
	const pct = t && t.total ? Math.round((t.done / t.total) * 100) : 0;
	return h(
		'article',
		{ class: 'fw-card' },
		h(
			'div',
			{ class: 'fw-card-kind' },
			kindChip(x.kind),
			x.column === 'waiting' ? ' · Waiting' : ' · In progress'
		),
		h('h4', { class: 'fw-card-title' }, itemLink(c, x)),
		x.status_line ? h('p', { class: 'fw-card-line' }, x.status_line) : null,
		x.kind === 'project' && t && t.total
			? h(
					'div',
					{ class: 'fw-progress' },
					h(
						'div',
						{
							class: 'fw-bar',
							role: 'progressbar',
							'aria-valuenow': t.done,
							'aria-valuemax': t.total,
							'aria-label': 'Tasks done'
						},
						h('span', { class: 'fw-bar-fill', style: `width:${pct}%` })
					),
					h('span', { class: 'fw-progress-text' }, `${t.done} of ${t.total} tasks`)
				)
			: null,
		x.kind === 'project' && x.milestone
			? h(
					'p',
					{ class: 'fw-card-sub' },
					dotted(`Milestone ${x.milestone.position} of ${x.milestone.of}`, x.milestone.title)
				)
			: null,
		x.kind === 'job' && t
			? h(
					'p',
					{ class: 'fw-card-sub' },
					dotted(`${t.open} open`, `${x.done_this_week ?? 0} done this week`)
				)
			: null,
		x.waiting ? h('p', { class: 'fw-waiting' }, x.waiting) : null,
		h(
			'p',
			{ class: 'fw-card-foot' },
			dotted(count(x.sessions, 'session'), ago(x.last_activity), who(x.agent, c.owner))
		)
	);
}

const doneRow = (c: Ctx, x: DoneRow) =>
	h(
		'article',
		{ class: 'fw-done-row' },
		h('span', { class: 'fw-done-check' }, icon('check')),
		h(
			'div',
			null,
			h('h4', { class: 'fw-card-title' }, itemLink(c, x)),
			h('p', { class: 'fw-card-sub' }, dotted(KIND[x.kind], ago(x.at)))
		)
	);
