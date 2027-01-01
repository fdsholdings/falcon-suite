import type { ControlUiViewContext } from 'openclaw/plugin-sdk/control-ui';
import { createFeatureClient } from 'openclaw/plugin-sdk/feature-contract';
import { contract } from '../contract.js';
import type { Note } from '../stream.js';
export const PAGE_ID = 'work';
function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
	const element = document.createElement(tag);
	element.textContent = text;
	return element;
}
export function mountWork(container: HTMLElement, first: ControlUiViewContext) {
	let ctx = first,
		rev = 0;
	const client = createFeatureClient(contract, ctx.host);
	const root = el('div');
	root.className = 'fw-brief';
	container.append(root);
	const heading = el('h2', 'Across your conversations');
	root.append(heading, el('p', 'Checking recent conversations…'));
	async function render() {
		const mine = ++rev;
		try {
			const { goals: notes, coverage } = (await client.invoke('read', { view: 'home' })) as {
				goals: Note[];
				coverage: string;
			};
			if (mine !== rev || ctx.signal.aborted) return;
			const body = el('div');
			function section(
				label: string,
				lines: (n: Note) => string[],
				empty: string,
				optional = false
			) {
				const group = el('section');
				group.append(el('h3', label));
				for (const note of notes)
					for (const line of lines(note)) {
						const item = el('article');
						item.append(el('p', line));
						const details = el(
							'small',
							note.agent.replace(/^agent:/, '') + ' · ' + new Date(note.at).toLocaleString()
						);
						const open = el('button', 'Open chat');
						open.onclick = () =>
							ctx.host.sessions.open({ sessionKey: note.session, agentId: note.agent.slice(6) });
						if (note.basis && note.basis !== line) item.append(el('blockquote', note.basis));
						item.append(details, open);
						if (optional) {
							const dismiss = el('button', 'Dismiss');
							dismiss.onclick = async () => {
								dismiss.disabled = true;
								try {
									await client.invoke('dismiss', { id: note.id, idea: line });
									await render();
								} catch {
									dismiss.disabled = false;
									dismiss.textContent = 'Could not dismiss · Retry';
								}
							};
							item.append(dismiss);
						}
						group.append(item);
					}
				if (group.children.length === 1) {
					if (!empty) return;
					group.append(el('p', empty));
				}
				body.append(group);
			}
			section(
				'What changed after my reply',
				(n) =>
					[
						n.correction,
						n.delivery && 'Delivery ' + n.delivery + '. ' + n.delivery_check,
						n.notice && n.notice !== 'posted' ? 'Chat follow-up unconfirmed.' : undefined
					].filter(Boolean) as string[],
				''
			);
			section(
				'What needs you',
				(n) => (n.decision ? [n.decision] : []),
				'No open questions found.'
			);
			section(
				'What’s happening',
				(n) => {
					const text = [n.goal, n.update, ...n.restrictions].filter(Boolean).join(' · ');
					return text ? [text] : [];
				},
				'Keep talking as usual. Continuing work will appear here.'
			);
			section('What could we do?', (n) => n.ideas, 'No new suggestions.', true);
			root.replaceChildren(heading, el('small', coverage), body);
		} catch {
			if (mine === rev)
				root.replaceChildren(
					heading,
					el('p', 'Could not load your conversations. Reopen Work to retry.')
				);
		}
	}
	const off = client.on('changed', () => void render());
	void render();
	return {
		update(next: ControlUiViewContext) {
			ctx = next;
			void render();
		},
		dispose() {
			rev++;
			off();
			root.remove();
		}
	};
}
