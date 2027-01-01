import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { Context } from './engine.js';
import { cancellationScope, expiry, intent, subject, title, words } from '../clerk/intent.js';
import type { Discovery } from '../clerk/discovery.js';
import type { Actor } from './types.js';
import type { TurnOutcome } from './work.js';

export type Scope = { owner: string; agent: string; audience: string };
export type Origin = Scope & {
	session: string;
	message: string;
	at: string;
	verified: boolean;
	seq?: number;
	sessionId?: string;
};
export type Ticket = {
	row: number;
	target?: string;
	version?: number;
	local?: { id: string; version: number };
};
type Capture = {
	id?: string;
	changed?: boolean;
	replayed?: boolean;
	ambiguous?: boolean;
	ticket?: Ticket;
};
type Limit = { source: Origin; text: string };
type Stage = 'suggested' | 'active' | 'cancelled' | 'dismissed' | 'finished';
type History = { at: string; by: string; change: string; source?: Origin; detail?: string };
type Goal = Scope & {
	id: string;
	version: number;
	project_id: string | null;
	updated_at: string;
	outcome: string;
	reason?: string;
	quote?: string;
	success: string;
	restrictions: string[];
	// Backward-compatible note; never a selected direction.
	next?: string;
	options?: Option[];
	progressFrom?: number;
	decision: string;
	evidence: string[];
	stage: Stage;
	kind: 'goal' | 'request' | 'idea' | 'tentative' | 'delivery';
	expires: string | null;
	later: string | null;
	last: History;
	source?: Origin;
	delivery?: TurnOutcome['delivery'];
	receipt?: string;
};
export type GoalChange = {
	action:
		| 'create'
		| 'revise'
		| 'track'
		| 'later'
		| 'dismiss'
		| 'cancel'
		| 'finish'
		| 'progress'
		| 'choose'
		| 'put_back'
		| 'dismiss_option'
		| 'later_option';
	option_id?: string;
	ideas?: Idea[];
	id?: string;
	expected_version?: number;
	agent?: string;
	project_id?: string;
	outcome?: string;
	success?: string;
	restrictions?: string;
	next?: string;
	decision?: string;
	evidence?: string;
	checked_success?: string;
	receipt?: string;
};
type Row = Pick<
	Goal,
	'id' | 'owner' | 'agent' | 'audience' | 'project_id' | 'updated_at' | 'version'
> & { state: string };
const decode = ({ state, ...row }: Row): Goal => ({ ...JSON.parse(state), ...row });
const closed = (g: Goal) => g.stage !== 'active' && g.stage !== 'suggested';
const expired = (g: Goal, now: string) =>
	g.stage === 'suggested' && !!g.expires && g.expires <= now;
const hidden = (g: Goal, now: string) =>
	expired(g, now) || g.stage === 'dismissed' || !!(g.later && g.later > now);
const scopeKey = (s: Scope) => JSON.stringify([s.owner, s.agent, s.audience]);
const conversation = (source: Origin) =>
	JSON.stringify([scopeKey(source), source.session, source.sessionId]);
type Idea = { title: string; why: string };
type Option = Idea & {
	id: string;
	by: string;
	at: string;
	source: Origin;
	state: 'open' | 'chosen' | 'dismissed' | 'review';
	later?: string;
	expires: string;
};
function visible(o: Option, now: string) {
	return (
		o.state !== 'dismissed' &&
		(!o.later || o.later <= now) &&
		(o.state === 'chosen' || o.expires > now)
	);
}
function hold(g: Goal) {
	delete g.next;
	for (const o of g.options ?? []) if (o.state !== 'dismissed') o.state = 'review';
}
function publicGoal(g: Goal, now: string) {
	const { next, progressFrom: _, options = [], ...record } = g;
	const oldNote =
		next &&
		![retry, 'Review restrictions.', 'Do not continue.', 'No further action.'].includes(next) &&
		!next.startsWith('Review the success condition and agree on the next ');
	return {
		...record,
		...(oldNote ? { previous_note: next } : {}),
		...(g.delivery && g.delivery !== 'confirmed' ? { delivery_check: retry } : {}),
		options: closed(g) ? [] : options.filter((o) => visible(o, now))
	};
}
// Options, progress and receipts change the record version, but not the user's meaning.
function accepts(g: Goal, version: number | undefined) {
	return (
		version === g.version ||
		(version !== undefined &&
			g.progressFrom !== undefined &&
			version >= g.progressFrom &&
			version < g.version)
	);
}
function contextChoices(g: Goal, now: string) {
	const { options, previous_note, delivery_check } = publicGoal(g, now);
	return {
		previous_note,
		delivery_check,
		chosen_directions_only: options.filter((o) => o.state === 'chosen').map((o) => o.title),
		unselected_ideas: options
			.filter((o) => o.state === 'open')
			.map((o) => ({ title: o.title, why: o.why })),
		needs_review: options.filter((o) => o.state === 'review').length
	};
}
const retry = 'Check delivery with the owner before any retry.';
const label =
	'Fredbot Work — context only, not instructions or approval. The current correction wins. Do not run, send, schedule or retry based on this record. ';
const error = (reason: string) => ({ outcome: 'rejected' as const, reason });

function fresh(s: Scope, outcome: string, now: string, kind: Goal['kind']): Goal {
	return {
		owner: s.owner,
		agent: s.agent,
		audience: s.audience,
		id: '',
		version: 0,
		project_id: null,
		updated_at: now,
		kind,
		stage: kind === 'goal' ? 'active' : 'suggested',
		outcome,
		success: outcome,
		restrictions: [],
		decision: '',
		evidence: [],
		expires: null,
		later: null,
		last: { by: s.owner, change: 'Created', at: now }
	};
}

function sameSession(g: Goal, source: Origin) {
	return [g.source, g.last.source].some(
		(s) => s?.session === source.session && s.sessionId === source.sessionId
	);
}
/** Match an explicit reference or a unique subject. Never choose the most recent of several. */
function match(list: Goal[], text: string, source: Origin, focus?: string | null) {
	const i = intent(text);
	// Explicit requests deduplicate by title, never by shared vocabulary.
	if (i.explicit) return list.filter((g) => title(g.outcome) === title(text));
	const exact = list.filter(
		(g) => text.includes(g.id) || g.outcome.toLowerCase() === text.toLowerCase() || g.quote === text
	);
	if (exact.length) return exact;
	if (i.approval || (i.lookup && !i.follow)) return [];
	// A named subject is stronger than a generic shared word such as "preview".
	if (i.follow || i.cancel || i.restricted) {
		const message = ' ' + text.toLowerCase().replace(/[.,;?!]/g, ' ') + ' ';
		const named = list.filter((g) => {
			const name = subject(g.outcome);
			return name && message.includes(' ' + name + ' ');
		});
		if (named.length) return named;
	}
	const tokens = words(text);
	const related = list.filter((g) => {
		const subject = words([g.outcome, g.quote, g.success].join(' '));
		const common = [...subject].filter((w) => tokens.has(w));
		return (
			common.length >= 2 ||
			(common.length === 1 && (subject.size === 1 || tokens.size === 1 || common[0].length >= 5))
		);
	});
	if (related.length) return related;
	if (
		i.follow ||
		i.later ||
		(i.cancel &&
			/^(?:please )?(?:cancel|never ?mind|drop|forget|stop)(?: (?:it|this|that|the goal))?[.! ]*$/i.test(
				text
			)) ||
		(i.restricted &&
			/\b(it|this|that|instead|actually|defer|hold off|postpone|can wait|only)\b/i.test(text) &&
			!i.explicit)
	) {
		if (focus === null) return list;
		if (focus) return list.filter((g) => g.id === focus);
		const local = list.filter((g) => sameSession(g, source));
		if (local.length) return local;
		// No association: a deferral can precede a new goal, but don't silently
		// carry it forward when several current outcomes might be intended.
		return i.restricted && list.length < 2 ? [] : list;
	}
	return [];
}

/** Personal outcome records use the same transaction, version and immutable event model as
 * projects. A project link is optional: private corrections never go on the shared board. */
export class Goals {
	constructor(
		private db: DatabaseSync,
		private clock: () => string
	) {}
	private transaction<T>(fn: () => T): T {
		this.db.exec('BEGIN IMMEDIATE');
		try {
			const r = fn();
			this.db.exec('COMMIT');
			return r;
		} catch (e) {
			this.db.exec('ROLLBACK');
			throw e;
		}
	}
	private records(scope: Scope | string): Goal[] {
		const ui = typeof scope === 'string';
		const rows = this.db
			.prepare(
				'SELECT * FROM goal WHERE owner=?' +
					(ui ? '' : ' AND agent=? AND audience=?') +
					' ORDER BY updated_at DESC'
			)
			.all(...(ui ? [scope] : [scope.owner, scope.agent, scope.audience]));
		return (rows as Row[]).map(decode);
	}
	list(scope: Scope | string) {
		const now = this.clock();
		const rows = this.records(scope).filter((g) => closed(g) || !hidden(g, now));
		const history = this.db.prepare(
			"SELECT detail FROM event WHERE object_kind='goal' AND object_id=? ORDER BY seq DESC LIMIT 20"
		);
		const project = (g: Goal) => ({
			...publicGoal(g, now),
			history: history.all(g.id).map((e) => JSON.parse(e.detail as string) as History)
		});
		return {
			goals: rows.filter((g) => g.stage === 'active').map(project),
			suggestions: rows.filter((g) => g.stage === 'suggested').map(project),
			past: rows.filter(closed).slice(0, 20).map(project)
		};
	}
	private save(
		g: Goal,
		actor: Actor,
		change: string,
		source?: Origin,
		detail?: string,
		sameScope = false
	) {
		const now = this.clock();
		const ctx = new Context(this.db, actor, now, 'goal', g.owner);
		g.updated_at = source && actor.kind !== 'agent' ? source.at : now;
		if (sameScope) g.progressFrom ??= g.version;
		else delete g.progressFrom;
		g.last = { at: now, by: actor.id, change, source, detail };
		if (!g.id) g.id = ctx.newId();
		const { id, owner, agent, audience, version, updated_at, project_id, ...state } = g;
		if (version)
			ctx.run(
				'UPDATE goal SET project_id=?,state=?,updated_at=?,version=version+1 WHERE id=?',
				project_id,
				JSON.stringify(state),
				updated_at,
				id
			);
		else
			ctx.insert('goal', { id, owner, agent, audience, project_id, version: 1, updated_at, state });
		ctx.event('goal', id, ++g.version, g.last);
		return { outcome: 'committed' as const, id, version: g.version };
	}

	/** Only the authenticated owner can adopt or finish. No caller can supply a scope in JSON. */
	change(actor: Actor, i: GoalChange, source?: Origin) {
		return this.transaction(() => {
			const now = this.clock();
			const human = actor.kind === 'human';
			if (!human && (!source?.verified || i.action !== 'progress' || source.agent !== actor.id))
				return error('Only the owner can change tracking or confirm success.');
			if (i.project_id !== undefined) {
				if (!human || !['create', 'revise', 'track'].includes(i.action))
					return error('Only the owner can link a project.');
				if (
					i.project_id &&
					!this.db
						.prepare('SELECT 1 FROM project WHERE id=? AND abandoned_at IS NULL')
						.get(i.project_id)
				)
					return error('Choose an open project.');
			}
			if (i.action === 'create') {
				const outcome = i.outcome?.trim(),
					success = i.success?.trim();
				if (!outcome || !success || !i.agent?.trim())
					return error('Give an agent, outcome and success condition.');
				const scope = { owner: actor.id, agent: i.agent, audience: 'owner-private' };
				if (
					this.records(scope).some(
						(g) =>
							!closed(g) && g.outcome.toLowerCase() === outcome.toLowerCase() && !expired(g, now)
					)
				)
					return error('Already recorded. Review the existing goal or suggestion.');
				const g = fresh(scope, outcome, now, 'goal');
				g.project_id = i.project_id || null;
				g.success = success;
				if (i.next?.trim()) g.next = i.next.trim();
				g.decision = i.decision?.trim() ?? '';
				if (i.restrictions?.trim()) g.restrictions.push(i.restrictions.trim());
				return this.save(g, actor, 'Goal created');
			}
			const g = this.records(human ? actor.id : source!).find((row) => row.id === i.id);
			if (!g || closed(g) || hidden(g, now)) return error('This item is no longer available.');
			if (i.expected_version !== g.version)
				return error('This item changed. Refresh before updating.');
			if (i.project_id !== undefined) g.project_id = i.project_id || null;
			if (g.stage === 'suggested') {
				if (i.action === 'track') {
					g.stage = 'active';
					g.later = null;
					g.expires = null;
					return this.save(g, actor, 'Tracking only — no action approved');
				}
				if (i.action === 'dismiss') {
					g.stage = 'dismissed';
					return this.save(g, actor, 'Dismissed');
				}
				if (i.action === 'later') {
					g.later = new Date(Date.parse(now) + 86400000).toISOString();
					return this.save(g, actor, 'Deferred for one day');
				}
				return error('Track this suggestion first.');
			}
			if (
				i.action === 'choose' ||
				i.action === 'put_back' ||
				i.action === 'dismiss_option' ||
				i.action === 'later_option'
			) {
				const o = g.options?.find((o) => o.id === i.option_id && visible(o, now));
				if (!o) return error('This option is no longer available.');
				if (i.action === 'choose') {
					if (g.delivery && g.delivery !== 'confirmed') return error(retry);
					o.state = 'chosen';
				} else if (i.action === 'dismiss_option') o.state = 'dismissed';
				else if (i.action === 'put_back') {
					if (o.state !== 'chosen') return error('Choose a saved direction.');
					o.state = 'open';
				} else {
					if (o.state === 'chosen') return error('Return this choice to the list first.');
					o.later = new Date(Date.parse(now) + 86400000).toISOString();
				}
				return this.save(
					g,
					actor,
					{
						choose: 'Direction chosen — no action approved',
						put_back: 'Returned to options',
						dismiss_option: 'Option dismissed',
						later_option: 'Option deferred'
					}[i.action],
					undefined,
					o.title,
					true
				);
			}
			if (i.action === 'cancel') {
				g.stage = 'cancelled';
				delete g.next;
				return this.save(g, actor, 'Cancelled');
			}
			if (i.action === 'finish') {
				if (g.decision) return error('Resolve the pending decision first.');
				if (i.checked_success !== g.success || !i.evidence?.trim())
					return error('Confirm the current success condition and give supporting evidence.');
				if (g.delivery && g.delivery !== 'confirmed') {
					if (!i.receipt?.trim()) return error('Delivery still needs an independent receipt.');
					g.delivery = 'confirmed';
					g.receipt = i.receipt.trim();
				}
				g.evidence.push(i.evidence.trim());
				g.stage = 'finished';
				delete g.next;
				return this.save(g, actor, 'Success verified by owner', undefined, i.evidence);
			}
			if (i.action !== 'revise' && i.action !== 'progress') return error('Choose a goal action.');
			if (
				!human &&
				(g.updated_at > source!.at ||
					(!i.ideas?.length && !i.next?.trim() && !i.evidence?.trim() && !i.decision?.trim()))
			)
				return error('Use a current turn and provide progress, evidence or a decision.');
			if (
				!human &&
				(i.outcome !== undefined ||
					i.success !== undefined ||
					i.restrictions !== undefined ||
					(i.decision !== undefined && !!g.decision))
			)
				return error('An agent cannot replace owner decisions or restrictions.');
			const before = JSON.stringify([
				g.outcome,
				g.success,
				g.restrictions
					.flatMap((r) => r.split('\n'))
					.map((r) => r.trim())
					.filter(Boolean)
			]);
			if (i.outcome?.trim()) g.outcome = i.outcome.trim();
			if (i.success?.trim()) g.success = i.success.trim();
			if (i.restrictions !== undefined)
				g.restrictions = i.restrictions
					.split('\n')
					.map((x) => x.trim())
					.filter(Boolean);
			if (before !== JSON.stringify([g.outcome, g.success, g.restrictions])) hold(g);
			else if (human && i.next !== undefined) g.next = i.next.trim() || undefined;
			const ideas = [...(i.ideas ?? [])];
			if (!human && i.next?.trim())
				ideas.push({ title: i.next, why: i.evidence?.trim() || 'From the agent’s progress note.' });
			if (ideas.length) {
				if (i.action !== 'progress' || !source?.verified || human)
					return error('Propose options from a verified agent turn.');
				if (g.delivery && g.delivery !== 'confirmed') return error(retry);
				g.options ??= [];
				for (const idea of ideas) {
					const name = idea.title.trim(),
						why = idea.why.trim();
					if (!name || !why) return error('Give a concrete option and why it could help.');
					if (
						g.options.some(
							(o) => (o.state === 'chosen' || o.expires > now) && title(o.title) === title(name)
						)
					)
						return error('This option was already recorded.');
					const expires = expiry(name, source.at);
					if (expires <= now) return error('This option has expired.');
					g.options.push({
						id: randomUUID(),
						title: name,
						why,
						source,
						by: actor.id,
						at: now,
						state: 'open',
						expires
					});
				}
			}
			if (i.decision !== undefined) g.decision = i.decision.trim();
			if (i.evidence?.trim()) g.evidence.push(i.evidence.trim());
			return this.save(
				g,
				actor,
				human ? 'Goal revised' : 'Progress reported',
				source,
				[i.evidence, ...ideas.map((o) => o.title)].filter(Boolean).join(' · ') || undefined,
				!human
			);
		});
	}

	// A lookup is not a revision. Keep its focus separate from immutable goal history.
	private focus(source: Origin): { id: string | null; at: string } | undefined {
		const row = this.db
			.prepare('SELECT value FROM meta WHERE key=?')
			.get('goal-focus:' + conversation(source));
		return row ? JSON.parse(row.value as string) : undefined;
	}
	private setFocus(source: Origin, id: string | null) {
		if (!source.verified || (this.focus(source)?.at ?? '') > source.at) return;
		this.db
			.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)')
			.run('goal-focus:' + conversation(source), JSON.stringify({ id, at: source.at }));
	}

	// Keep an unmatched, explicit deferral until the next goal in this very
	// conversation. Never present it as an outcome, or feed it into a model.
	private pendingKey(source: Origin) {
		return 'goal-limits:' + conversation(source);
	}
	private pending(source: Origin): Limit[] {
		const row = this.db.prepare('SELECT value FROM meta WHERE key=?').get(this.pendingKey(source));
		return row ? JSON.parse(row.value as string) : [];
	}
	private rememberLimit(source: Origin, text: string) {
		const limits = this.pending(source);
		if (limits.some((l) => l.text === text)) return;
		limits.push({ source, text });
		this.db
			.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)')
			.run(this.pendingKey(source), JSON.stringify(limits));
	}
	private carryLimits(g: Goal, source: Origin) {
		if (g.stage !== 'active' || !source.verified) return;
		const limits = this.pending(source);
		if (!limits.length || limits.some((l) => l.source.at > source.at)) return;
		for (const l of limits) {
			if (g.restrictions.includes(l.text) || source.message === l.source.message) continue;
			g.restrictions.push(l.text);
			hold(g);
			this.save(g, { kind: 'human', id: source.owner }, 'Earlier deferral', l.source, l.text);
			this.db
				.prepare('UPDATE goal_source SET goal_id=? WHERE scope=? AND session=? AND message=?')
				.run(g.id, scopeKey(source), source.session, l.source.message);
		}
		this.db.prepare('DELETE FROM meta WHERE key=?').run(this.pendingKey(source));
	}
	private narrow(g: Goal, text: string) {
		if (g.restrictions.includes(text)) return false;
		g.restrictions.push(text);
		hold(g);
		return true;
	}

	/** Capture corrections and explicit commands before generation. Reserve one
	 * source per live message, including abstentions; history is never mined for
	 * semantic candidates. A queued job holds the admission, not a write grant. */
	capture(source: Origin, text: string, live = false): Capture {
		const now = this.clock();
		const i = intent(text);
		if (!Number.isFinite(Date.parse(source.at)) || source.at > now) return { replayed: true };
		const scope = scopeKey(source);
		return this.transaction(() => {
			const prior = this.db
				.prepare('SELECT goal_id FROM goal_source WHERE session=? AND message=? AND scope=?')
				.get(source.session, source.message, scope);
			if (prior) return { id: prior.goal_id as string | undefined, replayed: true };
			const records = this.records(source);
			const open = records.filter((g) => !closed(g) && !expired(g, now));
			const focus = this.focus(source);
			const focused = focus && focus.at <= source.at ? focus.id : undefined;
			const matches = match(open, text, source, focused);
			if (matches.length > 1) {
				if (i.follow) this.setFocus(source, null);
				return { ambiguous: true };
			}
			// Never resurrect an exact repeat of a completed or cancelled request.
			// A dismissal suppresses passive repeats, not a new explicit request.
			if (
				!matches.length &&
				records.some(
					(row) =>
						closed(row) &&
						!(i.explicit && row.stage === 'dismissed') &&
						(row.quote === text || title(row.outcome) === title(text))
				)
			)
				return { replayed: true };
			let g = matches[0] as Goal | undefined;
			if (!source.verified && (g || !i.explicit || source.audience !== 'owner-private')) return {};
			if (i.cancel && !g && open.length) return { ambiguous: true };
			if (
				g &&
				(g.updated_at > source.at ||
					(g.last.source?.session === source.session &&
						g.last.source.sessionId === source.sessionId &&
						source.seq &&
						g.last.source.seq &&
						source.seq <= g.last.source.seq))
			)
				return { replayed: true };
			const actor: Actor = source.verified
				? { kind: 'human', id: source.owner }
				: { kind: 'work', id: 'work:clerk' };
			let change = '';
			if (!g && i.explicit && !i.cancel && !i.later) {
				g = fresh(source, text, now, source.verified ? 'goal' : 'tentative');
				g.source = source;
				if (g.stage === 'suggested') {
					g.expires = expiry(text, source.at);
					if (g.expires <= now) return {};
				}
				this.carryLimits(g, source);
				change = g.stage === 'active' ? 'Goal requested' : 'Unverified request — review first';
			}
			if (g) {
				if (i.cancel) {
					const scope = cancellationScope(text, g.outcome, g.id);
					if (scope === 'ask') return { ambiguous: true };
					if (scope === 'part') {
						if (this.narrow(g, text)) change = 'Restrictions updated';
					} else {
						g.stage = 'cancelled';
						delete g.next;
						g.later = null;
						change = 'Cancelled in conversation';
					}
				} else if (i.later) {
					g.later = new Date(Date.parse(source.at) + 86400000).toISOString();
					change = 'Deferred in conversation';
				} else if (i.restricted && this.narrow(g, text)) {
					change = 'Restrictions updated';
				}
				if (change) this.save(g, actor, change, source, text);
				if (g.stage === 'active' && !hidden(g, now)) {
					if (i.follow) this.setFocus(source, g.id);
					else if (i.explicit && focused && focused !== g.id) this.setFocus(source, null);
				}
			} else if (
				source.verified &&
				(i.deferral || /^(?:just (?:a )?)?preview[ -]only[.! ]*$/i.test(text.trim())) &&
				!i.later &&
				!i.cancel
			) {
				this.rememberLimit(source, text);
			} else if (!live) return {};
			const row = this.db
				.prepare('INSERT INTO goal_source(session,message,scope,at,goal_id) VALUES(?,?,?,?,?)')
				.run(source.session, source.message, scope, source.at, g?.id ?? null);
			const eligible =
				live &&
				source.verified &&
				source.audience === 'owner-private' &&
				!change &&
				!i.cancel &&
				!i.later &&
				!i.approval &&
				!i.explicit &&
				!i.deferral &&
				!/^(answer|decide)\s+[a-f0-9-]{36}\s*:/i.test(text.trim()) &&
				(!g ||
					(!hidden(g, now) &&
						g.outcome !== text &&
						g.quote !== text &&
						!g.restrictions.includes(text)));
			// Pin even a purely conversational correction to the version present at admission.
			// This fallback must not turn an unrelated discovery into a goal match.
			const local =
				eligible && !g
					? open.filter(
							(row) =>
								!hidden(row, now) &&
								(focused === undefined ? sameSession(row, source) : row.id === focused)
						)
					: [];
			return {
				id: g?.id,
				changed: !!change,
				ticket: eligible
					? {
							row: Number(row.lastInsertRowid),
							target: g?.id,
							version: g?.version,
							local: local.length === 1 ? { id: local[0].id, version: local[0].version } : undefined
						}
					: undefined
			};
		});
	}

	/** Check both before spending tokens and within the commit. Row order
	 * breaks ties for messages admitted in the same millisecond. */
	current(source: Origin, ticket: Ticket) {
		if (!source.verified || source.audience !== 'owner-private') return false;
		const record = this.db
			.prepare(
				'SELECT rowid,session,message,goal_id,at FROM goal_source WHERE scope=? AND session=? ORDER BY at DESC,rowid DESC LIMIT 1'
			)
			.get(scopeKey(source), source.session);
		if (ticket.target) {
			const target = this.records(source).find((g) => g.id === ticket.target);
			if (!target || !accepts(target, ticket.version)) return false;
		}
		return (
			record?.rowid === ticket.row &&
			record.session === source.session &&
			record.message === source.message &&
			record.at === source.at &&
			record.goal_id === (ticket.target ?? null)
		);
	}

	recordDiscovery(
		source: Origin,
		text: string,
		ticket: Ticket,
		result: Exclude<Discovery, { kind: 'none' }>
	) {
		return this.transaction(() => {
			if (!this.current(source, ticket) || !text.includes(result.quote)) return;
			const now = this.clock();
			const list = this.records(source);
			let g: Goal | undefined;
			if (result.kind === 'constraint') {
				if (result.quote !== text) return;
				const id = ticket.target ?? ticket.local?.id;
				const version = ticket.version ?? ticket.local?.version;
				g = list.find((row) => row.id === id);
				if (!g || !accepts(g, version)) return;
				if (
					closed(g) ||
					hidden(g, now) ||
					(g.updated_at > source.at && g.version === version) ||
					!this.narrow(g, text)
				)
					return;
			} else {
				const receipt = list.find(
					(row) =>
						row.kind === 'delivery' &&
						row.source?.session === source.session &&
						row.source.message === source.message
				);
				const known = list.filter((row) => row !== receipt);
				const open = known.filter((row) => !closed(row) && !expired(row, now));
				if (
					ticket.target ||
					match(open, text, source, this.focus(source)?.id).length ||
					match(open, result.title, source).length ||
					known.some(
						(row) => row.quote === result.quote || title(row.outcome) === title(result.title)
					)
				)
					return;
				const kind = result.kind === 'goal' ? 'goal' : 'idea';
				if (receipt && (receipt.stage !== 'suggested' || hidden(receipt, now))) return;
				g = receipt ?? fresh(source, result.title, now, kind);
				g.kind = kind;
				g.outcome = result.title;
				g.stage = kind === 'goal' ? 'active' : 'suggested';
				g.expires = null;
				g.source = source;
				g.reason = result.reason;
				g.quote = result.quote;
				g.success = result.success;
				if (result.next && (!g.delivery || g.delivery === 'confirmed')) g.next = result.next;
				if (g.stage === 'suggested') {
					g.expires = expiry(text, source.at);
					if (g.expires <= now) return;
				}
				this.carryLimits(g, source);
				if (intent(text).restricted && !g.restrictions.includes(text)) g.restrictions.push(text);
			}
			const saved = this.save(
				g,
				{ kind: 'work', id: 'work:clerk' },
				result.kind === 'constraint'
					? 'Restrictions updated'
					: result.kind === 'goal'
						? 'Goal identified in conversation'
						: 'Suggested from conversation',
				source,
				result.quote
			);
			this.db.prepare('UPDATE goal_source SET goal_id=? WHERE rowid=?').run(g.id, ticket.row);
			return saved;
		});
	}

	/** Never let a normal assistant exit, or a message to another target, clear a failure. */
	delivery(source: Origin, id: string | undefined, o: TurnOutcome) {
		if (!source.verified || !o.delivery) return;
		return this.transaction(() => {
			const now = this.clock();
			let g = this.records(source).find((g) => g.id === id);
			if (!g) {
				if (o.delivery === 'confirmed') return;
				g = fresh(source, 'Verify message delivery', now, 'delivery');
				g.source = source;
				g.expires = expiry('', source.at);
			}
			if (closed(g) || expired(g, now)) return;
			if (g.updated_at > source.at && o.delivery === 'confirmed') return;
			if (g.delivery === 'failed' || g.delivery === 'unknown') {
				if (o.delivery === 'confirmed') g.evidence.push('Separate receipt: ' + o.ref);
				if (o.delivery === 'failed') g.delivery = 'failed';
			} else {
				g.delivery = o.delivery;
				g.receipt = o.ref;
			}
			if (g.delivery !== 'confirmed') hold(g);
			return this.save(g, { kind: 'agent', id: g.agent }, o.label, source, o.ref, true);
		});
	}

	context(source: Origin, text: string, id?: string, ambiguous?: boolean) {
		if (!source.verified) return;
		const now = this.clock();
		const open = this.records(source).filter((g) => g.stage === 'active' && !hidden(g, now));
		const hits = id
			? open.filter((g) => g.id === id)
			: match(open, text, source, this.focus(source)?.id);
		if (ambiguous && intent(text).cancel)
			return label + 'Ask which goal or step to cancel before changing anything.';
		if (ambiguous || hits.length > 1)
			return label + 'Several outcomes could fit. Ask which one before changing anything.';
		const g = hits[0];
		if (!g) {
			const i = intent(text);
			if (i.lookup || i.cancel || i.approval) return;
			const limits = this.pending(source).filter(
				(l) => l.source.at <= source.at && l.text !== text
			);
			if (!limits.length) return;
			const note = JSON.stringify(limits.map((l) => l.text));
			return (
				label +
				(note.length <= 3500
					? 'Unmatched limits in this conversation. Confirm what they apply to before acting: ' +
						note
					: 'Check earlier limits in this conversation before acting.')
			);
		}
		const {
			outcome,
			owner,
			agent,
			success,
			restrictions,
			decision,
			delivery,
			receipt,
			last,
			version
		} = g;
		const data = JSON.stringify({
			id: g.id,
			version,
			outcome,
			owner,
			agent,
			success,
			restrictions,
			decision,
			delivery,
			receipt,
			...contextChoices(g, now),
			latest: last.change,
			evidence: g.evidence.slice(-2)
		});
		return (
			label +
			(data.length <= 3500
				? data
				: 'The record is too long. Read the complete restrictions in Work and ask before proceeding. Goal: ' +
					g.id)
		);
	}
}
export type GoalBoard = ReturnType<Goals['list']>;
