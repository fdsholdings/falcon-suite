#!/usr/bin/env node
// Offline only. Never edit a live config, an install index, or an account/credential store.
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual, parseArgs } from 'node:util';

const ids = new Map([
	['falcon-link', 'fredbot-tools'],
	['falcon-vault', 'fredbot-vault'],
	['falcon-work', 'fredbot-work']
]);
const names = new Map([
	['falcon_link_accounts', 'fredbot_tools_accounts'],
	['falcon_link_status', 'fredbot_tools_status'],
	['falcon_vault', 'fredbot_vault'],
	...['', '_ask', '_finding', '_job', '_plan', '_read', '_task'].map((s) => [
		'falcon_work' + s,
		'fredbot_work' + s
	])
]);
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
function check(ok, message) {
	if (!ok) throw new Error(message);
}
function renamed(list) {
	check(Array.isArray(list), 'Invalid plugin policy.');
	return [...new Set(list.map((id) => ids.get(id) ?? id))];
}

// OpenClaw expands plugin groups by exact ID only. Globs match individual tool names,
// so only mirror those matches between old and new names during the compatibility window.
function policyNames(list, deny) {
	check(Array.isArray(list) && list.every((x) => typeof x === 'string'), 'Invalid tool policy.');
	const result = new Set(list.map((rule) => ids.get(rule.trim().toLowerCase()) ?? rule));
	const patterns = list.map(
		(rule) =>
			new RegExp(
				'^' +
					rule
						.trim()
						.toLowerCase()
						.split('*')
						.map((s) => RegExp.escape(s))
						.join('.*') +
					'$'
			)
	);
	const covers = (key) => patterns.some((re) => re.test(key));
	for (const [legacy, current] of names) {
		if (covers(legacy) && !covers(current)) result.add(current);
		if (covers(current) && !covers(legacy)) result.add(legacy);
	}
	// A new operation gets no implicit individual grant, but still respects an old family denial.
	if (deny && covers('falcon_work_goal') && !covers('fredbot_work_goal'))
		result.add('fredbot_work_goal');
	return [...result];
}

const legacyNames = new Map([...names].map(([old, id]) => [id, old]));
function migrateActions(actions) {
	if (!record(actions)) return;
	// The Gateway compares normalized tool names. Reject conflicting ceilings before
	// mirroring them, including duplicates that differ only in case or whitespace.
	const rules = new Map();
	for (const [key, rule] of Object.entries(actions)) {
		const normalized = key.trim().toLowerCase();
		const id = names.get(normalized) ?? normalized;
		if (!legacyNames.has(id) && id !== 'fredbot_work_goal') continue;
		check(
			!rules.has(id) || isDeepStrictEqual(rules.get(id), rule),
			'Conflicting Gateway tool action rules.'
		);
		rules.set(id, rule);
		delete actions[key];
	}
	for (const [id, rule] of rules) {
		actions[id] = rule;
		if (legacyNames.has(id)) actions[legacyNames.get(id)] = rule;
	}
}

function migratePolicy(policy) {
	if (!record(policy)) return;
	for (const key of ['allow', 'alsoAllow', 'deny'])
		if (Object.hasOwn(policy, key)) policy[key] = policyNames(policy[key], key === 'deny');
	for (const by of ['byProvider', 'toolsBySender'])
		for (const p of Object.values(policy[by] ?? {})) migratePolicy(p);
	const gate = policy.gatewayPolicy;
	if (gate) {
		migratePolicy(gate);
		migrateActions(gate.actions);
	}
}
// Visit the host's policy layers, not arbitrary extension config, prompts or SecretRef targets.
function hostPolicies(node) {
	if (!node || typeof node !== 'object') return;
	for (const [key, value] of Object.entries(node)) {
		if (key === 'tools') migratePolicy(value);
		if (key === 'toolsBySender')
			for (const policy of Object.values(value ?? {})) migratePolicy(policy);
		if (!['config', 'metadata', 'env', 'secrets', 'plugins'].includes(key)) hostPolicies(value);
	}
}

function migrateProviders(providers) {
	if (!providers) return;
	check(record(providers), 'Invalid secret providers.');
	const legacy = 'falcon-vault',
		current = 'fredbot-vault';
	const known = (id) => id === legacy || id === current;
	const owned = [];
	for (const provider of Object.values(providers)) {
		const owner = provider?.pluginIntegration;
		if (!known(owner?.pluginId)) continue;
		check(
			provider.source === 'exec' && known(owner.integrationId),
			'Unknown Vault provider integration. Review it before migration.'
		);
		owner.pluginId = current;
		owner.integrationId = current;
		owned.push(provider);
	}
	if (!owned.length) return;
	if (Object.hasOwn(providers, current)) {
		check(
			owned.includes(providers[current]),
			'The Fredbot Vault provider alias belongs to another provider.'
		);
	} else {
		check(
			owned.every((p) => isDeepStrictEqual(p, owned[0])),
			'Choose a canonical Vault provider before migration.'
		);
		providers[current] = structuredClone(owned[0]);
	}
}

export function migrateConfig(source) {
	check(record(source), 'Expected a JSON configuration object.');
	const config = structuredClone(source);
	JSON.stringify(config, (key, value) => {
		check(
			key !== '$include',
			'Includes need an operator review. Migrate the owning files without flattening them.'
		);
		return value;
	});
	const plugins = config.plugins ?? {};
	check(record(plugins) && record(plugins.entries ?? {}), 'Invalid plugins configuration.');
	const entries = plugins.entries ?? {};
	for (const id of [...Object.keys(entries), ...(plugins.allow ?? []), ...(plugins.deny ?? [])]) {
		check(
			typeof id === 'string' && ![...ids.keys()].some((key) => id === key + '-preview'),
			'Invalid ID or retired preview installation; review separately.'
		);
	}
	for (const [old, id] of ids) {
		check(
			!plugins.installs?.[old] && !plugins.installs?.[id],
			'Import retired plugins.installs records into the OpenClaw machine index before migration.'
		);
		check(
			!plugins.load?.paths?.some((p) => p.split(/[\\/]/).includes(old)),
			'Replace explicit legacy plugin load paths before migration.'
		);
		if (!Object.hasOwn(entries, old)) continue;
		check(
			!Object.hasOwn(entries, id),
			'Conflicting plugin entries. Reconcile settings and permissions before migration.'
		);
		const entry = entries[old];
		check(record(entry) && record(entry.config ?? {}), 'Invalid plugin settings.');
		entry.config ??= {};
		if (old !== 'falcon-work') entry.config.legacyTools ??= true;
		else delete entry.config.legacyTools;
		entries[id] = entry;
		delete entries[old];
	}
	for (const key of ['allow', 'deny'])
		if (Object.hasOwn(plugins, key)) plugins[key] = renamed(plugins[key]);
	for (const [slot, value] of Object.entries(plugins.slots ?? {}))
		if (ids.has(value)) plugins.slots[slot] = ids.get(value);
	migrateProviders(config.secrets?.providers);
	hostPolicies(config);
	return config;
}

function present(file, kind = 'file') {
	const stat = lstatSync(file, { throwIfNoEntry: false });
	check(
		!stat || (kind === 'dir' ? stat.isDirectory() : stat.isFile()),
		'Unexpected state file, directory or symbolic link.'
	);
	return !!stat;
}
function checkSchema(file, versions) {
	if (!present(file)) return;
	const db = new DatabaseSync(file, { readOnly: true });
	try {
		check(
			versions.includes(db.prepare('PRAGMA user_version').get().user_version),
			'Unsupported database schema. Restore a supported version; no data was moved.'
		);
	} finally {
		db.close();
	}
}

export function preflight(stateDir) {
	check(
		isAbsolute(stateDir) && present(stateDir, 'dir'),
		'Use an absolute path to an offline state snapshot.'
	);
	for (const [old, id] of ids) {
		const dirs = [old, id].map((key) => join(stateDir, key)).filter((d) => present(d, 'dir'));
		check(dirs.length <= 1, 'Conflicting ' + id + ' stores. Reconcile before migration.');
		check(
			!present(join(stateDir, old + '-preview'), 'dir'),
			'Retired preview state requires a separate migration.'
		);
		const installs = ['extensions', 'npm/node_modules/@fdsouvenir']
			.flatMap((base) => [old, id].map((key) => join(stateDir, base, key)))
			.filter((dir) => present(dir, 'dir'));
		check(
			installs.length <= 1,
			'Multiple installations of ' + id + '. Remove duplicate ownership first.'
		);
		if (!dirs.length) continue;
		const dir = dirs[0];
		if (id === 'fredbot-work') checkSchema(join(dir, 'work.db'), [100, 101]);
		if (id === 'fredbot-vault' && present(join(dir, 'audit.db'))) {
			check(
				present(join(stateDir, 'passwords.kdbx')),
				'Existing audit history without a Vault database. Restore the snapshot.'
			);
			checkSchema(join(dir, 'audit.db'), [1]);
		}
		if (id === 'fredbot-tools' && present(join(dir, 'accounts.json'))) {
			const data = readJson(join(dir, 'accounts.json'));
			check(
				data?.version === 1 && Array.isArray(data.accounts),
				'Unsupported Tools account registry.'
			);
		}
	}
	check(
		present(join(stateDir, 'passwords.kdbx')) === present(join(stateDir, 'vault.key')),
		'Restore both Vault database and key before migration.'
	);
}
function readJson(file) {
	try {
		return JSON.parse(readFileSync(file, 'utf8'));
	} catch {
		throw new Error('Expected readable, strict JSON. No settings or values were printed.');
	}
}
if (import.meta.main) {
	try {
		const {
			values: { state, config, output }
		} = parseArgs({
			options: { state: { type: 'string' }, config: { type: 'string' }, output: { type: 'string' } }
		});
		check(
			state && (!config || isAbsolute(config)) && (!output || isAbsolute(output)),
			'Usage: node scripts/migrate.mjs --state /offline/snapshot [--config /offline/config.json] [--output /private/candidate.json]'
		);
		preflight(state);
		const source = readJson(config ?? join(state, 'openclaw.json'));
		if (source.plugins?.entries?.['falcon-work'] || present(join(state, 'falcon-work'), 'dir'))
			console.warn(
				'Breaking change: Work archives the old database. Retire or rewrite dependent automations and review conversation access before installing.'
			);
		const candidate = migrateConfig(source);
		if (output)
			writeFileSync(output, JSON.stringify(candidate, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
		console.log(
			'Preflight passed. ' +
				(isDeepStrictEqual(source, candidate)
					? 'No configuration changes required.'
					: 'Configuration migration required.') +
				(output ? ' Private candidate written.' : ' Dry run only.')
		);
	} catch (error) {
		console.error(
			error instanceof TypeError ? 'Invalid configuration or command options.' : error.message
		);
		process.exitCode = 1;
	}
}
