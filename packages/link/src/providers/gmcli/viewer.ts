import WebSocket from 'ws';
import { lstatSync } from 'node:fs';
type Viewer = { socket: string; target: string };
const keys: Record<string, number> = {
	Enter: 13,
	Tab: 9,
	Backspace: 8,
	Delete: 46,
	ArrowLeft: 37,
	ArrowRight: 39,
	ArrowUp: 38,
	ArrowDown: 40,
	Escape: 27
};
export type Action = {
	kind: string;
	text?: string;
	key?: string;
	x?: number;
	y?: number;
	dy?: number;
};
// Only the private socket from the running CLI is reachable. No client-supplied
// target, URL, script, protocol method or raw protocol response crosses this boundary.
export async function view(v: Viewer, a: Action) {
	const stat = lstatSync(v.socket);
	if (!stat.isSocket() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0)
		throw Error();
	const ws = new WebSocket('ws+unix://' + v.socket + ':/devtools/page/' + v.target, {
		headers: { Host: '127.0.0.1' },
		handshakeTimeout: 2500,
		maxPayload: 2 ** 20,
		perMessageDeflate: false
	});
	let seq = 0;
	let resolveNext: (v: any) => void, rejectNext: () => void;
	const opened = new Promise<void>((resolve, reject) => {
		ws.once('open', resolve);
		rejectNext = reject;
	});
	ws.on('error', () => rejectNext());
	ws.on('close', () => rejectNext());
	ws.on('message', (raw) => {
		try {
			const r = JSON.parse(raw.toString());
			if (r.id === seq) {
				if (r.error) rejectNext();
				else resolveNext(r.result);
			}
		} catch {
			rejectNext();
		}
	});
	const call = (method: string, params: object = {}) =>
		new Promise<any>((resolve, reject) => {
			resolveNext = resolve;
			rejectNext = reject;
			if (ws.readyState !== WebSocket.OPEN) return reject();
			ws.send(JSON.stringify({ id: ++seq, method, params }));
		});
	const timeout = setTimeout(() => ws.terminate(), 5000);
	try {
		await opened;
		return await interact(call, a);
	} finally {
		clearTimeout(timeout);
		ws.terminate();
	}
}

export async function interact(call: (method: string, params?: object) => Promise<any>, a: Action) {
	async function googlePage() {
		const { frameTree } = await call('Page.getFrameTree');
		const url = new URL(frameTree.frame.url);
		if (!['https://accounts.google.com', 'https://messages.google.com'].includes(url.origin))
			throw Error('Outside sign-in');
	}
	await googlePage();
	if (a.kind === 'click' || a.kind === 'wheel') {
		if (!(
			typeof a.x === 'number' &&
			a.x >= 0 &&
			a.x <= 1 &&
			typeof a.y === 'number' &&
			a.y >= 0 &&
			a.y <= 1
		))
			throw Error();
		const { cssVisualViewport: p } = await call('Page.getLayoutMetrics');
		const pos = { x: a.x * p.clientWidth, y: a.y * p.clientHeight };
		if (a.kind === 'click') {
			for (const type of ['mousePressed', 'mouseReleased'])
				await call('Input.dispatchMouseEvent', { type, ...pos, button: 'left', clickCount: 1 });
		} else if (typeof a.dy === 'number' && Math.abs(a.dy) <= 1000)
			await call('Input.dispatchMouseEvent', {
				type: 'mouseWheel',
				...pos,
				deltaX: 0,
				deltaY: a.dy
			});
		else throw Error();
	} else if (a.kind === 'text' && a.text && a.text.length <= 512) {
		await call('Input.insertText', { text: a.text });
	} else if (a.kind === 'key' && a.key && Object.hasOwn(keys, a.key)) {
		for (const type of ['keyDown', 'keyUp'])
			await call('Input.dispatchKeyEvent', {
				type,
				key: a.key,
				code: a.key,
				windowsVirtualKeyCode: keys[a.key],
				...(type === 'keyDown' && a.key === 'Enter' ? { text: '\r' } : {})
			});
	} else if (a.kind !== 'frame') throw Error();
	if (a.kind !== 'frame') await googlePage();
	const { data } = await call('Page.captureScreenshot', {
		format: 'jpeg',
		quality: 65,
		captureBeyondViewport: false
	});
	if (typeof data !== 'string' || data.length > 700000) throw Error();
	return { image: data };
}
