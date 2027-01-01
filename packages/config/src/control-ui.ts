import { defineControlUiPlugin, type ControlUiViewContext } from 'openclaw/plugin-sdk/control-ui';
import { createFeatureClient } from 'openclaw/plugin-sdk/feature-contract';
import { contract } from './contract.js';
import { el, behaviorEditor } from './editor-ui.js';
import { PLUGIN_ID } from './identity.js';
import './control-ui.css';

type AgentRow = { id: string; name?: string };
type MemorySettings = { private: boolean; shared: boolean; background: boolean };
type AgentSettings = { enabled: boolean; memory: MemorySettings };
type Overview = {
	switches?: Record<string, boolean>;
	agents?: Record<string, AgentSettings>;
};

const DEFAULT_MEMORY: MemorySettings = { private: true, shared: false, background: true };

function mount(container: HTMLElement, context: ControlUiViewContext) {
	const host = context.host;
	const feature = createFeatureClient(contract, host);
	const root = el('section', undefined, 'fc-page');
	const header = el('header', undefined, 'fc-header');
	header.append(
		el('h1', 'Fredbot Config'),
		el(
			'p',
			'Choose an agent’s role, communication and boundaries. Prompt and workspace memory switches save immediately. Behavior changes require preview and save.',
			'fc-description'
		)
	);
	const scope = el('details', undefined, 'fc-scope');
	scope.append(
		el('summary', 'Which turns change?'),
		el(
			'p',
			'Enabled embedded OpenClaw turns use this prompt. Reported CLI, native Codex, ACP and other harnesses stay stock. Older hosts may omit path or harness; missing values remain eligible. Off or a failed prompt build leaves OpenClaw in control. Workspace memory switches do not change your memory provider.'
		)
	);
	header.append(scope);
	const notice = el('p', undefined, 'fc-notice');
	notice.setAttribute('role', 'status');
	const list = el('ul', undefined, 'fc-list');
	list.setAttribute('aria-label', 'Gateway agents');
	root.append(header, notice, list);
	container.append(root);

	let settings: Record<string, AgentSettings> = {};
	let loaded = false;
	let failed: string | null = null;
	let saveError: string | null = null;
	let disposed = false;
	let editor: { id: string; node: HTMLElement } | undefined;
	let renderedRows = '';
	const busy = new Set<string>();

	const agents = () => (host.agents.rows as readonly AgentRow[]) ?? [];
	const agentSettings = (id: string): AgentSettings =>
		settings[id] ?? { enabled: false, memory: { ...DEFAULT_MEMORY } };

	function setNotice(text: string, error = false) {
		notice.textContent = text;
		notice.classList.toggle('fc-notice-error', error);
	}

	function toggle(agentId: string, checked: boolean, input: HTMLInputElement) {
		if (busy.has(agentId)) return;
		busy.add(agentId);
		input.disabled = true;
		void feature
			.invoke('set', { agent_id: agentId, enabled: checked }, { agentId })
			.then((value: unknown) => {
				const result = value as { agent_id: string; enabled: boolean; memory?: MemorySettings };
				if (disposed) return;
				const current = agentSettings(result.agent_id);
				settings = {
					...settings,
					[result.agent_id]: {
						enabled: result.enabled,
						memory: result.memory ?? current.memory
					}
				};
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

	function toggleMemory(
		agentId: string,
		key: keyof MemorySettings,
		checked: boolean,
		input: HTMLInputElement
	) {
		const busyKey = agentId;
		if (busy.has(busyKey)) return;
		busy.add(busyKey);
		input.disabled = true;
		void feature
			.invoke('set_memory', { agent_id: agentId, memory: { [key]: checked } }, { agentId })
			.then((value: unknown) => {
				const result = value as { agent_id: string; enabled: boolean; memory: MemorySettings };
				if (disposed) return;
				settings = {
					...settings,
					[result.agent_id]: { enabled: result.enabled, memory: result.memory }
				};
				saveError = null;
			})
			.catch((error: unknown) => {
				if (disposed) return;
				const message = error instanceof Error ? error.message : String(error);
				saveError = `Could not save memory settings: ${message}`;
			})
			.finally(() => {
				busy.delete(busyKey);
				if (!disposed) render();
			});
	}

	function memoryRow(agentId: string, key: keyof MemorySettings, label: string) {
		const row = el('label', undefined, 'fc-memory-row');
		const input = el('input', undefined, 'fc-switch');
		input.type = 'checkbox';
		input.setAttribute('aria-label', `${label} for ${agentId}`);
		input.checked = agentSettings(agentId).memory[key];
		input.disabled = busy.has(agentId) || !!editor;
		input.addEventListener('change', () => toggleMemory(agentId, key, input.checked, input));
		row.append(el('span', label), input);
		return row;
	}

	function rowKey() {
		return JSON.stringify(agents().map(({ id, name }) => [id, name]));
	}

	function render() {
		renderedRows = rowKey();
		if (editor && !agents().some((row) => row.id === editor?.id)) editor = undefined;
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
			const current = agentSettings(agent.id);
			const item = el('li', undefined, 'fc-row');
			const label = el('label', undefined, 'fc-label');
			const copy = el('span', undefined, 'fc-agent');
			copy.append(el('span', name, 'fc-agent-name'));
			if (name !== agent.id) copy.append(el('span', agent.id, 'fc-agent-id'));
			const input = el('input', undefined, 'fc-switch');
			input.type = 'checkbox';
			input.setAttribute('role', 'switch');
			input.setAttribute('aria-label', `Fredbot v1 prompt for ${name}`);
			input.checked = current.enabled;
			input.disabled = busy.has(agent.id) || !!editor;
			input.addEventListener('change', () => toggle(agent.id, input.checked, input));
			label.append(copy, input);
			item.append(label);
			if (current.enabled) {
				const memory = el('fieldset', undefined, 'fc-memory');
				memory.append(el('legend', 'Automatically include workspace MEMORY.md'));
				memory.append(
					memoryRow(agent.id, 'private', 'Private chats and DMs'),
					memoryRow(agent.id, 'shared', 'Groups, channels and rooms'),
					memoryRow(
						agent.id,
						'background',
						'Background runs (cron, heartbeat, subagents, isolated)'
					)
				);
				item.append(memory);
			}
			if (editor?.id === agent.id) item.append(editor.node);
			else {
				const edit = el('button', 'Edit behavior', 'fc-edit');
				edit.type = 'button';
				edit.setAttribute('aria-label', `Edit behavior for ${name}`);
				edit.disabled = !!editor || busy.size > 0;
				edit.addEventListener('click', () => {
					if (busy.size || editor) return;
					editor = {
						id: agent.id,
						node: behaviorEditor(feature, agent.id, () => {
							editor = undefined;
							render();
						})
					};
					render();
				});
				item.append(edit);
			}
			list.append(item);
		}
	}

	const unsubscribe = host.subscribe(() => {
		if (!disposed && rowKey() !== renderedRows) render();
	});
	void host.agents.refresh().catch(() => undefined);
	void feature
		.invoke('overview', {})
		.then((value: unknown) => {
			const result = value as Overview;
			if (disposed) return;
			const next: Record<string, AgentSettings> = { ...(result.agents ?? {}) };
			for (const [id, enabled] of Object.entries(result.switches ?? {})) {
				if (enabled && !next[id]) next[id] = { enabled: true, memory: { ...DEFAULT_MEMORY } };
			}
			settings = next;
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
