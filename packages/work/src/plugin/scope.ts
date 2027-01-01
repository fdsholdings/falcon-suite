export type Origin = {
	agent: string;
	owner: string;
	session: string;
	sessionId?: string;
	message: string;
	at: string;
	verified: boolean;
	audience: string;
};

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
