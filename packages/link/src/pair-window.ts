// Serialize input with frames. Never replay input on a transport error.
type Action = { kind: string; text?: string; key?: string; x?: number; y?: number; dy?: number };
export function pairWindow(send: (a: Action) => Promise<{ image: string }>, active: () => boolean) {
	const box = document.createElement('div');
	const help = document.createElement('p');
	help.textContent =
		'Click a field, then type or paste. Use Enter to continue. This browser runs on your Office.';
	const screen = document.createElement('img');
	screen.alt = 'Google sign-in window';
	screen.tabIndex = 0;
	screen.draggable = false;
	screen.className = 'fl-pair-window';
	box.setAttribute('aria-live', 'off');
	box.append(help, screen);
	let timer: ReturnType<typeof setTimeout>,
		busy = false,
		failed = false;
	const queue: Action[] = [];
	const alive = () => active() && box.isConnected;
	async function flush() {
		if (!alive() || busy || failed) return;
		busy = true;
		const action = queue.shift() ?? { kind: 'frame' };
		try {
			const result = await send(action);
			if (alive()) screen.src = 'data:image/jpeg;base64,' + result.image;
		} catch {
			if (action.kind !== 'frame') {
				failed = true;
				queue.length = 0;
				help.textContent =
					'Input interrupted. Cancel and start again if the phone prompt does not appear.';
			} else help.textContent = 'Waiting for the sign-in window…';
		} finally {
			busy = false;
			if (alive() && !failed) timer = setTimeout(flush, queue.length ? 0 : 650);
		}
	}
	function input(a: Action) {
		if (!alive() || failed || !screen.hasAttribute('src')) return;
		const last = queue.at(-1);
		if (
			a.kind === 'text' &&
			last?.kind === 'text' &&
			last.text &&
			a.text &&
			last.text.length + a.text.length <= 512
		)
			last.text += a.text;
		else if (queue.length < 64) queue.push(a);
		clearTimeout(timer);
		void flush();
	}
	function point(e: MouseEvent) {
		const r = screen.getBoundingClientRect();
		return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
	}
	screen.onclick = (e) => {
		screen.focus();
		input({ kind: 'click', ...point(e) });
	};
	screen.onwheel = (e) => {
		e.preventDefault();
		input({ kind: 'wheel', ...point(e), dy: Math.max(-1000, Math.min(1000, e.deltaY)) });
	};
	screen.onkeydown = (e) => {
		if (e.ctrlKey || e.metaKey || e.altKey || e.key === 'Tab') return;
		if (e.key.length === 1) input({ kind: 'text', text: e.key });
		else if (
			[
				'Enter',
				'Backspace',
				'Delete',
				'ArrowLeft',
				'ArrowRight',
				'ArrowUp',
				'ArrowDown',
				'Escape'
			].includes(e.key)
		)
			input({ kind: 'key', key: e.key });
		else return;
		e.preventDefault();
		e.stopPropagation();
	};
	screen.onpaste = (e) => {
		e.preventDefault();
		const text = e.clipboardData?.getData('text/plain');
		if (text && text.length <= 512) input({ kind: 'text', text });
	};
	timer = setTimeout(flush, 0);
	return box;
}
