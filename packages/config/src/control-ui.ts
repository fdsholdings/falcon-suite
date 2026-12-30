import { defineControlUiPlugin, type ControlUiViewContext } from 'openclaw/plugin-sdk/control-ui';
import { createFeatureClient } from 'openclaw/plugin-sdk/feature-contract';
import { contract } from './contract.js';
import { PLUGIN_ID } from './identity.js';
import './control-ui.css';

type AgentRow = { id: string; name?: string };
type Overview = { switches?: Record<string, boolean> };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string) {
	const node = document.createElement(tag);
	if (text !== undefined) node.textContent = text;
	if (cls) node.className = cls;
	return node;
}

function mount(container: HTMLElement, context: ControlUiViewContext) {
	const host = context.host;
	const feature = createFeatureClient(contract, host);
	const root = el('section', undefined, 'fc-page');
	const header = el('header', undefined, 'fc-header');
	header.append(
		el('h1', 'Fredbot Config'),
		el('p', 'Choose which agents use the Fredbot v1 system prompt.', 'fc-description')
	);
	const notice = el('p', undefined, 'fc-notice');
	notice.setAttribute('role', 'status');
	const list = el('ul', undefined, 'fc-list');
	list.setAttribute('aria-label', 'Gateway agents');
	root.append(header, notice, list);
	container.append(root);

	let switches: Record<string, boolean> = {};
	let loaded = false;
	let failed: string | null = null;
	let saveError: string | null = null;
	let disposed = false;
	const busy = new Set<string>();

	const agents = () => (host.agents.rows as readonly AgentRow[]) ?? [];

	function setNotice(text: string, error = false) {
		notice.textContent = text;
		notice.classList.toggle('fc-notice-error', error);
	}

	function toggle(agentId: string, checked: boolean, input: HTMLInputElement) {
		if (busy.has(agentId)) return;
		busy.add(agentId);
		input.disabled = true;
		void feature
			.invoke('set', { agent_id: agentId, enabled: checked })
			.then((value: unknown) => {
				const result = value as { agent_id: string; enabled: boolean };
				if (disposed) return;
				const next = { ...switches };
				if (result.enabled) next[result.agent_id] = true;
				else delete next[result.agent_id];
				switches = next;
				saveError = null;
			})
			.catch((error: unknown) => {
				if (disposed) return;
				const message = error instanceof Error ? error.message : String(error);
				saveError = `Could not save the switch: ${message}`;
				(host.ui as unknown as { showToast?: (toast: unknown) => void }).showToast?.({
					message: `Could not save ${agentId}'s switch.`,
					severity: 'error',
					placement: 'action'
				});
			})
			.finally(() => {
				busy.delete(agentId);
				if (!disposed) render();
			});
	}

	function render() {
		list.replaceChildren();
		if (failed) {
			setNotice(failed, true);
			return;
		}
		if (!loaded) {
			setNotice('Loading…');
			return;
		}
		const rows = agents();
		if (rows.length === 0) {
			setNotice('No Gateway agents found.');
			return;
		}
		setNotice(saveError ?? '', saveError !== null);
		for (const agent of rows) {
			const name = agent.name?.trim() || agent.id;
			const item = el('li', undefined, 'fc-row');
			const label = el('label', undefined, 'fc-label');
			const copy = el('span', undefined, 'fc-agent');
			copy.append(el('span', name, 'fc-agent-name'));
			if (name !== agent.id) copy.append(el('span', agent.id, 'fc-agent-id'));
			const input = el('input', undefined, 'fc-switch');
			input.type = 'checkbox';
			input.setAttribute('role', 'switch');
			input.setAttribute('aria-label', `Fredbot v1 prompt for ${name}`);
			input.checked = switches[agent.id] === true;
			input.disabled = busy.has(agent.id);
			input.addEventListener('change', () => toggle(agent.id, input.checked, input));
			label.append(copy, input);
			item.append(label);
			list.append(item);
		}
	}

	const unsubscribe = host.subscribe(() => render());
	void host.agents.refresh().catch(() => undefined);
	void feature
		.invoke('overview', {})
		.then((value: unknown) => {
			const result = value as Overview;
			if (disposed) return;
			switches = result.switches ?? {};
			loaded = true;
			render();
		})
		.catch((error: unknown) => {
			if (disposed) return;
			failed = `Could not load switches: ${error instanceof Error ? error.message : String(error)}`;
			render();
		});
	render();

	return {
		dispose() {
			disposed = true;
			unsubscribe();
			root.remove();
		}
	};
}

export default defineControlUiPlugin({
	id: PLUGIN_ID,
	activate(host) {
		host.ui.registerPage({ id: 'config', label: 'Fredbot Config', mount });
		host.ui.registerNavigation({
			id: 'config',
			label: 'Fredbot Config',
			page: { id: 'config' },
			icon: 'settings'
		});
	}
});
