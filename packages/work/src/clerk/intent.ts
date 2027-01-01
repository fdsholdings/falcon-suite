/** Local matching, explicit tracking commands and guardrails. Never infer an idea or approval here. */
const day = 86_400_000;
const stop = new Set(
	'the cancel drop forget please status what when which where want need have will about into that then later with this only please could would should lets goal track work make show keep idea maybe instead from dont just again there plan defer'.split(
		' '
	)
);

export function words(text: string) {
	return new Set(
		(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])
			.filter((w) => !stop.has(w))
			.map((w) => w.replace(/s$/, ''))
	);
}

export function expiry(text: string, at: string): string {
	const start = Date.parse(at);
	const iso = text.match(/\b\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d)?Z)?\b/i)?.[0];
	const duration = text.match(
		/\b(?:in|for|within|after)\s+(\d{1,4})\s*(minutes?|mins?|hours?|hrs?|days?)\b/i
	);
	const until = iso
		? Date.parse(iso.length === 10 ? iso + 'T23:59:59Z' : iso)
		: duration
			? start +
				Number(duration[1]) *
					(/^m/i.test(duration[2]) ? 60000 : /^h/i.test(duration[2]) ? 3600000 : day)
			: /\b(today|tonight|this evening|this morning)\b/i.test(text)
				? (Math.floor(start / day) + 1) * day
				: /\btomorrow\b/i.test(text)
					? (Math.floor(start / day) + 2) * day
					: start + 7 * day;
	return Number.isFinite(until) ? new Date(until).toISOString() : at;
}

const tracking = /^(?:please )?track (?:a |this )?(?:goal|outcome):\s*/i;
const cancellation =
	/^(?:please |actually[,:]? |let's )*(?:cancel|never ?mind|forget|drop|stop working on|scrap|abandon|disregard)\b/i;

export const reviewStep = 'Review restrictions.';

export function title(text: string) {
	return text
		.trim()
		.replace(tracking, '')
		.toLowerCase()
		.replace(/[.! ]+$/, '');
}

// A full subject can be named without the tracking command or trailing restrictions.
export function subject(text: string) {
	return title(text)
		.replace(/\s+only[.;].*$/, '')
		.replace(/\s+only$/, '')
		.replace(/^(?:prepare )?(?:the )?/, '');
}

export function cancellationScope(text: string, outcome: string, id: string) {
	const command = text.trim().replace(/’/g, "'");
	if (!cancellation.test(command)) return 'ask';
	const object = title(command.replace(cancellation, '')).replace(/^(?:the )?goal[: ]+/, '');
	const name = subject(outcome);
	if (
		object === id ||
		object === title(outcome) ||
		/^(?:this|that|the) goal$/.test(object) ||
		(name && object.replace(/^the /, '') === name)
	)
		return 'whole';
	if (name && (object.endsWith(' for ' + name) || object.endsWith(' for the ' + name)))
		return 'part';
	return 'ask';
}

export function intent(text: string) {
	const s = text.trim().replace(/’/g, "'");
	const cancel =
		cancellation.test(s) ||
		/\b(?:don't|do not) (?:pursue|proceed with|continue|do (?:that|it|this))\b/i.test(s);
	const later =
		/^(?:(?:actually|please)[,:]? )*(?:not now|later|pause (?:this|it|that|the goal)|put (?:this|it|that) on hold|defer (?:this|it|that|the goal))\b/i.test(
			s
		);
	const lookup =
		/^(?:please )?(?:what|when|where|find|show|list|look up|search|tell me|can you (?:find|show|list|look up))\b/i.test(
			s
		) && !/^what if\b|\b(?:preview|draft)\b/i.test(s);
	const approval =
		/^(?:yes|approved?|ok(?:ay)?|go ahead|do it|sounds good|you can proceed|i approve)(?:[.! ]*)$/i.test(
			s
		);
	const restricted =
		!lookup &&
		/\b(?:only|no|not yet|do not|don't|defer|hold off|postpone|can wait|save (?:the )?.{1,50} for later|wait on|without|instead|except|skip|avoid|never|not until|leave .{1,60} for later)\b/i.test(
			s
		);
	const explicit = tracking.test(s) && !!title(s);
	const deferral = /^(?:(?:actually|please)[,:]? )*(?:defer|postpone|hold off)\b/i.test(s);
	const follow =
		/\b(?:resume|continue|carry on|progress|where (?:were we|did we|are we)|what's next|pick (?:it|this) up|status|my goals?)\b/i.test(
			s
		);
	return { explicit, deferral, cancel, later, approval, restricted, follow, lookup };
}
