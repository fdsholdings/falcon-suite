import type { Origin } from '../store/goals.js';

// Newer hosts supply a prepared, revocable audience. Older SDKs do not declare it.
// Never derive private access from the session key, an agent-supplied argument or text.
type Audience = { kind?: string; agentId?: string; sessionKey?: string; sessionId?: string };
export type Hook = {
	trigger?: string;
	jobId?: string;
	readOnly?: boolean;
	sandboxed?: boolean;
	agentId?: string;
	sessionKey?: string;
	sessionId?: string;
	runId?: string;
	channel?: string;
	messageProvider?: string;
	senderId?: string;
	accountId?: string;
	memoryAudience?: Audience;
	assertMemoryAudienceCurrent?: () => void;
	inputProvenance?: { kind?: string };
	executionPath?: string;
	agentHarnessId?: string;
	hookInvocation?: { assertActive(): void };
};

// A channel identifier is not a Control UI profile even if the strings look identical.
function ownerFor(channel: string, sender: string, accountId?: string) {
	return channel === 'webchat'
		? 'person:' + sender
		: 'channel:' + JSON.stringify([channel, accountId ?? '', sender]);
}

export function admitted(ctx: Hook, messageId: string | undefined, at: string): Origin | undefined {
	const a = ctx.memoryAudience;
	const sender = ctx.senderId?.trim();
	const message = messageId || ctx.runId;
	if (
		ctx.trigger !== 'user' ||
		ctx.jobId ||
		ctx.readOnly ||
		ctx.sandboxed ||
		!ctx.agentId ||
		!ctx.sessionKey ||
		!message ||
		!sender ||
		!a ||
		a.agentId !== ctx.agentId
	)
		return;
	if (ctx.executionPath && ctx.executionPath !== 'embedded') return;
	if (ctx.inputProvenance && ctx.inputProvenance.kind !== 'external_user') return;
	if (
		a.kind !== 'owner-private' &&
		(a.kind !== 'conversation' ||
			!a.sessionId ||
			a.sessionId !== ctx.sessionId ||
			a.sessionKey !== ctx.sessionKey)
	)
		return;
	ctx.hookInvocation?.assertActive();
	ctx.assertMemoryAudienceCurrent?.();
	const channel = ctx.channel || ctx.messageProvider;
	if (!channel) return;
	const owner = ownerFor(channel, sender, ctx.accountId);
	const audience =
		a.kind === 'owner-private' ? a.kind : JSON.stringify([a.sessionKey, a.sessionId]);
	return {
		agent: 'agent:' + ctx.agentId,
		owner,
		audience,
		session: ctx.sessionKey,
		sessionId: ctx.sessionId,
		message,
		at,
		verified: ctx.inputProvenance?.kind === 'external_user'
	};
}

export type DeliveryRequester = {
	channel?: string;
	accountId?: string;
	senderId?: string;
	senderIsOwner?: boolean;
};

// The embedded tool hook has run/session coordinates but may omit requester.
// Additional requester evidence can disqualify a receipt, never admit a turn.
export function sameDeliveryRequester(source: Origin, requester?: DeliveryRequester) {
	if (!requester) return true;
	const { channel, senderId, accountId, senderIsOwner } = requester;
	if (source.audience === 'owner-private' && senderIsOwner === false) return false;
	if (source.owner.startsWith('person:'))
		return (
			(!channel || channel === 'webchat') && (!senderId || source.owner === 'person:' + senderId)
		);
	if (!channel && !senderId && !accountId) return true;
	return !!channel && !!senderId && source.owner === ownerFor(channel, senderId, accountId);
}

export function sameToolScope(
	source: Origin,
	tool: {
		agentId?: string;
		requesterSenderId?: string;
		requesterProfile?: { id?: string };
		inputProvenance?: { kind?: string };
		sessionKey?: string;
		sessionId?: string;
		messageChannel?: string;
		agentAccountId?: string;
		memoryAudience?: Audience;
		assertMemoryAudienceCurrent?: () => void;
		assertInvocationCurrent?: () => void;
	}
) {
	tool.assertInvocationCurrent?.();
	if (tool.inputProvenance && tool.inputProvenance.kind !== 'external_user') return false;
	const profile = tool.requesterProfile?.id;
	if (profile && tool.requesterSenderId && profile !== tool.requesterSenderId) return false;
	const scope = admitted(
		{
			agentId: tool.agentId,
			sessionKey: tool.sessionKey,
			sessionId: tool.sessionId,
			trigger: 'user',
			channel: tool.messageChannel,
			accountId: tool.agentAccountId,
			senderId: tool.requesterSenderId ?? (tool.messageChannel === 'webchat' ? profile : undefined),
			memoryAudience: tool.memoryAudience,
			assertMemoryAudienceCurrent: tool.assertMemoryAudienceCurrent
		},
		source.message,
		source.at
	);
	return (
		source.verified &&
		scope?.owner === source.owner &&
		scope.agent === source.agent &&
		scope.audience === source.audience &&
		scope.session === source.session &&
		scope.sessionId === source.sessionId
	);
}

type UserMessage = {
	role?: string;
	content?: unknown;
	provenance?: { kind?: string };
	idempotencyKey?: string;
	timestamp?: number;
	display?: boolean;
	senderIsOwner?: boolean;
	sender?: { id?: string; identity?: { type?: string; id?: string }; forwarded?: boolean };
	__openclaw?: {
		senderIsOwner?: boolean;
		senderId?: string;
		senderIdentity?: { type?: string; id?: string };
		forwarded?: boolean;
	};
};

// 2026.12.24 puts authenticated attribution on the transcript message, not
// necessarily on the prompt hook. Neither a bare sender ID nor text is proof.
function privateProfile(m: UserMessage) {
	const meta = m.__openclaw;
	const identity = meta ? meta.senderIdentity : m.sender?.identity;
	const id = meta ? meta.senderId : m.sender?.id;
	if (
		m.role !== 'user' ||
		m.display === false ||
		meta?.forwarded ||
		m.sender?.forwarded ||
		m.provenance?.kind !== 'external_user' ||
		(meta ? meta.senderIsOwner : m.senderIsOwner) !== true ||
		identity?.type !== 'profile' ||
		typeof id !== 'string' ||
		!id.trim() ||
		identity.id !== id
	)
		return;
	return id;
}

export type UserInput = { id: string; sender: string; text: string; at?: string };

export function privateInput(raw: unknown): UserInput | undefined {
	if (!raw || typeof raw !== 'object') return;
	const m = raw as UserMessage;
	const sender = privateProfile(m);
	const id = m.idempotencyKey;
	if (!sender || typeof id !== 'string' || !id.trim()) return;
	const text =
		typeof m.content === 'string'
			? m.content
			: Array.isArray(m.content)
				? m.content
						.filter((p) => p?.type === 'text' && typeof p.text === 'string')
						.map((p) => p.text)
						.join('\n')
				: '';
	if (!text.trim()) return;
	const time = new Date(m.timestamp ?? NaN);
	return { id, sender, text, at: Number.isFinite(time.getTime()) ? time.toISOString() : undefined };
}

/** A prompt may have only history. Use an exact admission key, never the
 * last user message, session creator, or the runner's assembled prompt. */
export function currentInput(
	event: { currentUserMessage?: string; currentUserMessageId?: string; messages?: unknown[] },
	ctx: Hook,
	written?: UserInput
) {
	const id = event.currentUserMessageId ?? (ctx.runId && ctx.runId + ':user');
	const rows = id
		? (event.messages ?? []).filter((m) => (m as UserMessage | null)?.idempotencyKey === id)
		: [];
	if (rows.length > 1) return;
	const message = rows.length ? privateInput(rows[0]) : written;
	if (rows.length && !message) return;
	if (message) {
		if (
			message.id !== id ||
			(written && (written.sender !== message.sender || written.text !== message.text)) ||
			ctx.memoryAudience?.kind !== 'owner-private' ||
			(ctx.channel ?? ctx.messageProvider) !== 'webchat' ||
			(ctx.senderId && ctx.senderId !== message.sender) ||
			(ctx.inputProvenance && ctx.inputProvenance.kind !== 'external_user') ||
			(event.currentUserMessage !== undefined && event.currentUserMessage !== message.text)
		)
			return;
		return {
			...message,
			ctx: { ...ctx, senderId: message.sender, inputProvenance: { kind: 'external_user' } }
		};
	}
	// A host may substitute a formatted prompt when no current message was
	// prepared. Require its independent admission ID as well as the user text.
	if (
		typeof event.currentUserMessage === 'string' &&
		event.currentUserMessage.trim() &&
		event.currentUserMessageId?.trim()
	)
		return { text: event.currentUserMessage, id: event.currentUserMessageId, ctx, at: undefined };
}

/** Historical turns have no live memory-audience grant. Only replay owner-marked,
 * profile-attributed private messages with exact ids, never the session creator. */
export function historical(
	agentId: string,
	session: string,
	sessionId: string,
	chatType: unknown,
	entry: any,
	at: string
): Origin | undefined {
	const m = entry.message;
	const profile = m && privateProfile(m);
	const message = entry.idempotencyKey || entry.entryId;
	if (chatType !== 'direct' || !profile || !message || !Number.isFinite(Date.parse(at))) return;
	return {
		agent: 'agent:' + agentId,
		owner: 'person:' + profile,
		audience: 'owner-private',
		session,
		sessionId,
		message,
		seq: Number(entry.seq),
		at: new Date(at).toISOString(),
		verified: true
	};
}
