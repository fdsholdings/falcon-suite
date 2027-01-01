// Offline scored replay. No labels enter the detector and no model or follow-up runs.
import { readFileSync } from 'node:fs';
import { local } from '../packages/work/dist/review.js';
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const inputs = new Map(
	read(process.argv[2])
		.filter((x) => x.role === 'user')
		.map((x) => [x.id, x.text])
);
const detected = new Map([...inputs].map(([id, t]) => [id, t.length <= 12000 ? local(t) : {}]));
const annotations = read(process.argv[3]);
console.log('Distinct user turns', inputs.size);
for (const action of ['goal', 'suggestion']) {
	const expected = new Set(annotations.filter((a) => a.action === action).map((a) => a.id));
	for (const id of expected) if (!inputs.has(id)) throw Error('Missing source turn');
	let hits = 0,
		falseAlarms = 0;
	for (const [id, pred] of detected)
		if (pred[action]) {
			if (expected.has(id)) hits++;
			else falseAlarms++;
		}
	console.log(action, { hits, misses: expected.size - hits, falseAlarms });
}
