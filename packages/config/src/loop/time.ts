export type CurrentTimeInput = {
	/** Caller-supplied clock; the function never reads the clock itself. */
	now: Date | string | number;
	timeZone: string;
};

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December'
];

function zonedParts(date: Date, timeZone: string) {
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone,
		weekday: 'long',
		month: 'long',
		day: 'numeric',
		year: 'numeric',
		hour: 'numeric',
		minute: '2-digit',
		hour12: true
	}).formatToParts(date);
	const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
	return {
		weekday: pick('weekday'),
		month: pick('month'),
		day: pick('day'),
		year: pick('year'),
		hour: pick('hour'),
		minute: pick('minute'),
		dayPeriod: pick('dayPeriod')
	};
}

/**
 * Per-turn Current Time block. Injected through appendContext so it follows the
 * user message while the cached system prompt prefix stays stable across turns.
 */
export function buildCurrentTimeBlock(input: CurrentTimeInput): string {
	const date = input.now instanceof Date ? input.now : new Date(input.now);
	if (Number.isNaN(date.getTime()))
		throw new TypeError('Invalid clock value for the Current Time block');
	const timeZone = input.timeZone || 'UTC';
	let p: ReturnType<typeof zonedParts>;
	try {
		p = zonedParts(date, timeZone);
	} catch {
		throw new RangeError(`Unknown time zone: ${timeZone}`);
	}
	const weekday = p.weekday || WEEKDAYS[date.getUTCDay()];
	const localDateTime = `${weekday}, ${p.month} ${p.day}, ${p.year} at ${p.hour}:${p.minute} ${p.dayPeriod}`;
	return [
		'This context is runtime-generated, not user-authored.',
		'',
		'## Current Time',
		`This message is being sent at: ${localDateTime}`,
		`Time zone: ${timeZone}`,
		`Day of week: ${weekday}`
	].join('\n');
}
