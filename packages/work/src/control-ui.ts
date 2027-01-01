import { defineControlUiPlugin, type ControlUiViewContext } from 'openclaw/plugin-sdk/control-ui';
import { createFeatureClient } from 'openclaw/plugin-sdk/feature-contract';
import { contract } from './contract.js';
import { PLUGIN_ID } from './identity.js';
import type { Follow, Mode } from './follow.js';
import './control-ui.css';
function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
	const e = document.createElement(tag);
	e.textContent = text;
	return e;
}
type Row = ReturnType<Follow['view']>[number];
const groups: [string, (r: Row) => string | undefined][] = [
	['What needs you', (n) => (n.held ? undefined : n.decision)],
	['Follow-ups', (n) => n.correction],
	['What’s happening', (n) => (n.goal ? [n.goal, n.update].filter(Boolean).join('\n') : undefined)],
	['What could we do?', (n) => n.idea],
	['Review status', (n) => n.status]
];
function mount(container: HTMLElement, first: ControlUiViewContext) {
	let ctx = first,
		rev = 0;
	const client = createFeatureClient(contract, first.host);
	const root = el('div');
	root.className = 'fb-outcomes';
	container.append(root);
	async function draw() {
		const mine = ++rev;
		try {
			const { items, mode } = (await client.invoke('overview', {})) as { items: Row[]; mode: Mode };
			if (mine !== rev || ctx.signal.aborted) return;
			const body = el('div');
			body.append(
				el('h2', 'Across your conversations'),
				el(
					'p',
					mode === 'off'
						? 'Work is off. An operator can enable preview in plugin settings.'
						: mode === 'shadow'
							? 'Preview · Decisions only. Nothing is sent to a chat.'
							: 'Private follow-ups · Last 30 days. Suggestions expire after a day.'
				)
			);
			if (mode !== 'off')
				for (const [title, get] of groups) {
					const list = el('section');
					list.append(el('h3', title));
					for (const n of items) {
						const value = get(n);
						if (!value) continue;
						const row = el('article');
						row.append(
							el(
								'small',
								[
									n.source.agent.slice(6),
									new Date(n.at).toLocaleString(),
									n.shadow ? 'Preview' : '',
									n.held ? 'On hold' : '',
									n.posted === false ? 'Chat delivery unconfirmed' : ''
								]
									.filter(Boolean)
									.join(' · ')
							),
							el('p', value)
						);
						const open = el('button', 'Open conversation');
						open.onclick = () =>
							ctx.host.sessions.open({
								agentId: n.source.agent.slice(6),
								sessionKey: n.source.session
							});
						row.append(open);
						if (n.idea && value === n.idea) {
							const dismiss = el('button', 'Dismiss');
							dismiss.onclick = async () => {
								dismiss.disabled = true;
								try {
									const result = (await client.invoke('dismiss', { id: n.id })) as { ok: boolean };
									if (!result.ok) throw Error();
									await draw();
								} catch {
									dismiss.textContent = 'Retry dismissal';
									dismiss.disabled = false;
								}
							};
							row.append(dismiss);
						}
						list.append(row);
					}
					if (list.children.length > 1) body.append(list);
				}
			if (body.children.length === 2 && mode !== 'off')
				body.append(el('p', 'Nothing to review yet.'));
			root.replaceChildren(body);
		} catch {
			if (mine === rev)
				root.replaceChildren(el('p', 'Could not load private follow-ups. Reopen Work to retry.'));
		}
	}
	const off = client.on('changed', () => void draw());
	void draw();
	return {
		update(next: ControlUiViewContext) {
			ctx = next;
			void draw();
		},
		dispose() {
			rev++;
			off();
			root.remove();
		}
	};
}
export default defineControlUiPlugin({
	id: PLUGIN_ID,
	activate(host) {
		host.ui.registerPage({ id: 'work', label: 'Fredbot Work', mount });
		host.ui.registerNavigation({
			id: 'work',
			label: 'Fredbot Work',
			page: { id: 'work' },
			icon: 'listChecks'
		});
	}
});
