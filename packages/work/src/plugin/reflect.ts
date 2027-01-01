import { reviewPrompt, interpret, type Review } from '../review.js';
import type { Origin } from './scope.js';
import type { Work } from '../stream.js';
type Input = {
	runtime: any;
	source: Origin;
	request: string;
	reply: string;
	evidence: string[];
	work: Work;
	through?: { sessionId: string; entryId: string };
	signal: AbortSignal;
	changed: () => void;
	enabled: boolean;
};
export async function review({
	runtime,
	source,
	request,
	reply,
	evidence,
	work,
	through,
	signal,
	changed,
	enabled
}: Input) {
	const agentId = source.agent.slice(6),
		sessionKey = source.session;
	const sys = runtime?.system;
	const current = () =>
		!signal.aborted &&
		runtime?.agent?.session
			?.listSessionEntries?.({ agentId, sessionKeys: [sessionKey], readOnly: true })
			?.some(
				({ sessionKey: key, entry }: any) =>
					key === sessionKey &&
					entry.sessionId === source.sessionId &&
					entry.chatType === 'direct' &&
					!entry.incognito
			);
	const empty: Review = { ideas: [] };
	if (!enabled) return;
	if (!current() || !sys?.captureSessionGeneration || !sys?.postSessionNotice) {
		work.problem(source, 'Review unavailable');
		changed();
		return;
	}
	const generation = await sys.captureSessionGeneration({ agentId, sessionKey });
	if (
		!generation ||
		generation.sessionKey !== sessionKey ||
		generation.agentId !== agentId ||
		generation.sessionId !== source.sessionId ||
		!current()
	)
		return;
	let result = empty;
	try {
		if (!through?.entryId || through.sessionId !== source.sessionId) throw Error('Missing anchor');
		const review = await runtime.subagent.runForkedTurn({
			sessionKey,
			through,
			prompt: reviewPrompt,
			tools: [],
			signal,
			timeoutMs: 45000,
			onSettled: async (outcome: any) => {
				if (
					!outcome.ok ||
					outcome.source?.sessionId !== generation.sessionId ||
					outcome.source.lifecycleRevision !== generation.lifecycleRevision
				)
					return null;
				return outcome.text;
			}
		});
		if (!current()) return;
		if (review.status !== 'settled' || !review.value) throw Error('No review');
		result = interpret(review.value, request, reply, evidence);
	} catch {
		if (!current()) return;
		work.problem(source, 'Incomplete review');
	}
	const notice = work.apply(source, result, reply);
	changed();
	if (!notice || !current()) return;
	// A transcript notice stays with the originating conversation. Never follow a mutable last channel.
	let posted = false;
	try {
		const response = await sys.postSessionNotice({
			generation,
			idempotencyKey: 'fredbot-work:' + notice.id,
			notice: { type: 'follow-through', text: notice.text, data: { id: notice.id } }
		});
		posted = response?.status === 'posted';
	} finally {
		if (!signal.aborted) {
			work.posted(source, posted);
			changed();
		}
	}
}
