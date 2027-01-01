export type TurnOutcome = {
	kind: 'message';
	label: string;
	delivery: 'failed' | 'unknown' | 'confirmed';
	ref?: string;
};
const clip = (s: string) => s.slice(0, 160);
const str = (s: unknown) => (typeof s === 'string' ? s : '');
const MESSAGE_TOOLS = new Set(['message', 'conversations_send', 'conversations_turn', 'tts']);
export function outcome(
	toolName: string,
	params: Record<string, unknown>,
	opts: { error?: string; toolKind?: string; result?: unknown } = {}
): TurnOutcome | null {
	const name = toolName.toLowerCase().replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '');
	if (MESSAGE_TOOLS.has(name)) {
		if (
			name === 'message' &&
			params.action &&
			!/^(send|reply|broadcast|sendAttachment|thread-reply)$/.test(str(params.action))
		)
			return null;
		const to = str(params.target) || str(params.conversationRef) || str(params.channel);
		// A returned tool envelope or a queued send is not proof of delivery.
		const r = opts.result as Record<string, unknown> | undefined;
		const details = r?.details as Record<string, unknown> | undefined;
		const facts = [r, details, r?.result, details?.result].filter(
			(v): v is Record<string, unknown> => !!v && typeof v === 'object'
		);
		const failed =
			opts.error !== undefined ||
			facts.some(
				(v) =>
					v.error ||
					v.isError ||
					v.ok === false ||
					v.success === false ||
					v.delivered === false ||
					/^(failed|error|undelivered|rejected)$/i.test(str(v.status))
			);
		const receipt = facts.find((v) => v.delivered === true || v.status === 'delivered');
		const ref = receipt && (str(receipt.receiptId) || str(receipt.messageId));
		const delivery = failed ? 'failed' : ref ? 'confirmed' : 'unknown';
		return {
			kind: 'message',
			delivery,
			label: clip('Delivery ' + delivery + (to ? ' to ' + to : '')),
			...(delivery === 'confirmed' && ref ? { ref: clip(ref) } : {})
		};
	}
	return null;
}
