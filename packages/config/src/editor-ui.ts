import type { FeatureClient } from 'openclaw/plugin-sdk/feature-contract';
import type { contract } from './contract.js';
import {
	emptyBehavior,
	fieldLimit,
	fieldNames,
	fields,
	roles,
	type Behavior,
	type Field
} from './behavior.js';
import type { EditorState, Preview } from './editor.js';
import type { ProviderReport } from './provider.js';
import type { FileReport } from './prompt.js';

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string) {
	const node = document.createElement(tag);
	if (text !== undefined) node.textContent = text;
	if (cls) node.className = cls;
	return node;
}

function button(label: string, run: () => void, primary = false) {
	const node = el('button', label, primary ? 'fc-primary' : '');
	node.type = 'button';
	node.addEventListener('click', run);
	return node;
}

function example(label: string, files: FileReport[], limit: number) {
	const panel = el('details');
	panel.append(el('summary', label), fileReport(files, limit));
	return panel;
}

function fileReport(files: FileReport[], limit: number) {
	const panel = el('div');
	panel.append(el('p', `Workspace · ${limit.toLocaleString()} characters per file`, 'fc-caption'));
	const list = el('ul', undefined, 'fc-files');
	for (const file of files) {
		const item = el('li', undefined, file.status === 'truncated' ? 'fc-overflow' : '');
		item.append(el('code', file.name), el('span', file.status));
		list.append(item);
	}
	panel.append(list);
	return panel;
}

function effect(state: EditorState) {
	const panel = el('div', undefined, 'fc-effect');
	const { revision, applied, last } = state;
	const result = applied
		? `r${applied.revision} · ${new Date(applied.at).toLocaleString()}`
		: 'not confirmed since startup';
	panel.append(el('strong', `Saved r${revision}`), el('span', `Last applied: ${result}`));
	let message =
		'Waiting for an eligible turn. Applied means the model input contained the saved behavior, not that the model followed it.';
	if (!state.enabled)
		message = 'Off · Saved behavior is inactive. Turn on the prompt switch to use it.';
	else if (last?.status === 'fallback')
		message = 'Last build failed · Config returned no prompt. OpenClaw’s stock prompt applies.';
	else if (last?.revision === revision) {
		if (last.status === 'applied')
			message = 'Confirmed in model input. This does not verify the model’s response.';
		else if (last.status === 'rendered')
			message = 'Rendered for an eligible turn. Model input has not been confirmed.';
		else
			message =
				'The last model input did not match this revision. Check host prompt permissions and other overrides.';
	}
	panel.append(el('p', message));
	if (last?.files.length) {
		const details = el('details');
		const cut = last.files.filter((f) => f.status === 'truncated');
		details.append(
			el(
				'summary',
				`Last rendered files · ${cut.length ? cut.map((f) => f.name).join(', ') + ' truncated' : 'no truncation'}`
			),
			fileReport(last.files, state.limit)
		);
		panel.append(details);
	}
	return panel;
}

function providerText(report: ProviderReport) {
	const description = {
		disabled: 'Disabled in host settings.',
		unknown: 'Unknown · no verified provider check.',
		incomplete: 'Provider ready · learning unknown · recall unknown.',
		degraded: 'Degraded · review provider diagnostics.',
		unavailable: 'Unavailable · check provider settings.'
	}[report.status];
	return `Memory provider: ${report.provider ?? 'not confirmed'} · ${description}${report.checkedAt ? ' Checked ' + new Date(report.checkedAt).toLocaleString() : ''}`;
}

export function behaviorEditor(
	feature: FeatureClient<typeof contract>,
	id: string,
	close: () => void
) {
	const root = el('section', undefined, 'fc-editor');
	const target = { agent_id: id };
	const options = { agentId: id };
	const status = el('p', 'Loading behavior…', 'fc-caption');
	status.setAttribute('role', 'status');
	const body = el('div');
	const result = el('div');
	const preview = el('div', undefined, 'fc-preview');
	preview.hidden = true;
	const controls = el('div', undefined, 'fc-actions');
	const cancel = button('Cancel', close);
	controls.append(cancel);
	result.append(preview, status, controls);
	root.append(el('h2', `Behavior · ${id}`), body, result);

	const state = async () => (await feature.invoke('behavior', target, options)) as EditorState;
	function setup(initial: EditorState) {
		let saved = initial;
		let draft = { ...saved.current };
		let reviewed: Preview | undefined;
		const current = el('div');
		const provider = el('p', '', 'fc-caption');
		const form = el('fieldset', undefined, 'fc-form');
		const save = button('Save changes', () => void commit(), true);
		const review = button('Preview changes', () => void renderPreview());
		const undo = button('Restore previous', () => {
			if (saved.previous) load(saved.previous);
		});
		const refresh = button('Refresh status', () => void refreshStatus());
		const row = el('div', undefined, 'fc-actions');
		row.append(refresh);
		body.append(
			current,
			provider,
			row,
			el(
				'p',
				'Applies to this agent across eligible chats, groups and background runs. Leave private information out. These instructions cannot grant permission or change host policy.',
				'fc-caption'
			),
			form
		);
		controls.prepend(review, save);
		const rolesPanel = el('div', undefined, 'fc-roles');
		const choices = new Map<Behavior['role'], HTMLInputElement>();
		form.append(el('legend', 'Role preset'), rolesPanel);
		for (const key of Object.keys(roles) as Behavior['role'][]) {
			const label = el('label');
			const radio = el('input');
			radio.type = 'radio';
			radio.name = `fc-role-${id}`;
			radio.value = key;
			radio.addEventListener('change', () => {
				if (!radio.checked) return;
				draft.role = key;
				invalidate();
			});
			choices.set(key, radio);
			const text = el('span');
			text.append(
				el('strong', roles[key].name),
				el(
					'span',
					roles[key].guidance || 'Keep custom fields and existing workspace instructions only.'
				)
			);
			label.append(radio, text);
			rolesPanel.append(label);
		}
		const inputs = new Map<Field, HTMLTextAreaElement>();
		for (const key of fieldNames) {
			const [title, hint] = fields[key];
			const label = el('label', title, 'fc-field');
			const input = el('textarea');
			input.maxLength = fieldLimit;
			input.rows = 2;
			input.placeholder = hint;
			input.addEventListener('input', () => {
				draft[key] = input.value;
				invalidate();
			});
			label.append(input);
			form.append(label);
			inputs.set(key, input);
		}
		const reset = el('div', undefined, 'fc-actions');
		reset.append(
			button('Use role defaults', () => load({ ...emptyBehavior, role: draft.role })),
			undo
		);
		form.append(
			reset,
			el(
				'p',
				'Defaults clear custom fields in the draft only. Restore loads the previous saved version. Neither changes workspace files.',
				'fc-caption'
			)
		);

		function busy(value: boolean) {
			form.disabled = value;
			save.disabled = value || !reviewed;
			review.disabled =
				value ||
				(draft.role === saved.current.role &&
					fieldNames.every((key) => draft[key] === saved.current[key]));
			undo.disabled = !saved.previous;
		}
		function invalidate() {
			cancel.textContent = 'Cancel';
			reviewed = undefined;
			preview.hidden = true;
			preview.replaceChildren();
			status.textContent = 'Draft only · Preview required before saving.';
			busy(false);
		}
		function load(value: Behavior) {
			draft = { ...value };
			for (const [key, input] of inputs) input.value = draft[key];
			for (const [key, radio] of choices) radio.checked = key === draft.role;
			invalidate();
		}
		function checkProvider() {
			provider.textContent = 'Checking memory provider…';
			void feature
				.invoke('provider_status', target, options)
				.then((value) => {
					provider.textContent = providerText(value as ProviderReport);
				})
				.catch(() => {
					provider.textContent = 'Memory provider: unknown · check unavailable.';
				});
		}
		async function refreshStatus() {
			refresh.disabled = true;
			checkProvider();
			try {
				const latest = await state();
				current.replaceChildren(effect(latest));
				if (latest.revision !== saved.revision) {
					reviewed = undefined;
					save.disabled = true;
					preview.hidden = true;
					status.textContent = 'Settings changed elsewhere. Cancel and reopen before saving.';
				}
			} catch {
				status.textContent = 'Could not refresh. Your draft is unchanged.';
			} finally {
				refresh.disabled = false;
			}
		}
		async function renderPreview() {
			invalidate();
			busy(true);
			status.textContent = 'Rendering preview…';
			try {
				reviewed = (await feature.invoke(
					'preview_behavior',
					{ ...target, revision: saved.revision, behavior: draft },
					options
				)) as Preview;
				const heading = el('h3', 'Preview · agent behavior');
				heading.tabIndex = -1;
				preview.append(
					heading,
					el('pre', reviewed.block || 'No added behavior. Existing instructions remain in place.'),
					el(
						'p',
						'The same behavior applies across these examples. Project filters, audience and available tools are resolved at runtime. File contents stay hidden.',
						'fc-caption'
					),
					example('Private chat · owner', reviewed.files, reviewed.limit),
					example('Shared chat', reviewed.shared, reviewed.limit),
					example('Background · isolated job', reviewed.background, reviewed.limit)
				);
				preview.hidden = false;
				status.textContent = reviewed.enabled
					? 'Not saved · Save to use on the next eligible turn.'
					: 'Not saved · The prompt switch is off. Saved changes will be inactive.';
				// Keep the preview, unsaved notice and actions together when they fit.
				result.scrollIntoView({ block: 'nearest', inline: 'nearest' });
				heading.focus();
			} catch {
				status.textContent = 'Could not preview. Check access or reopen if settings changed.';
			} finally {
				busy(false);
			}
		}
		async function commit() {
			if (!reviewed) return;
			busy(true);
			cancel.disabled = true;
			status.textContent = 'Saving…';
			try {
				saved = (await feature.invoke(
					'save_behavior',
					{ ...target, behavior: draft, revision: saved.revision, preview: reviewed.preview },
					options
				)) as EditorState;
				current.replaceChildren(effect(saved));
				load(saved.current);
				status.textContent = `Saved r${saved.revision}. ${saved.enabled ? 'Refresh after the next eligible turn to check application.' : 'Inactive while the prompt switch is off.'}`;
				cancel.textContent = 'Close';
			} catch {
				invalidate();
				status.textContent =
					'Save not confirmed. Reopen to check the latest settings before retrying.';
			} finally {
				cancel.disabled = false;
				busy(false);
			}
		}
		load(saved.current);
		status.textContent = '';
		current.append(effect(saved));
		checkProvider();
	}
	void state()
		.then(setup)
		.catch(() => {
			status.textContent = 'Could not open the editor. Check agent access and saved settings.';
		});
	return root;
}
