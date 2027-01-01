import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateConfig, preflight } from './migrate.mjs';
import { externalDatabase } from '../packages/vault/test/helpers.mjs';
import { Audit } from '../packages/vault/dist/store/audit.js';

const root = resolve(import.meta.dirname, '..');
const sdk =
	process.env.FREDBOT_TEST_OPENCLAW ||
	resolve(
		createRequire(join(root, 'packages/config/package.json')).resolve(
			'openclaw/plugin-sdk/feature-plugin'
		),
		'../../..'
	);
mkdirSync(join(root, '.stage'), { recursive: true });
const base = mkdtempSync(join(root, '.stage', 'migration-'));
after(() => rmSync(base, { recursive: true, force: true }));
// Only synthetic fixtures. No operator credentials, network or account commands.
process.env = {
	HOME: base,
	PATH: base,
	OPENCLAW_STATE_DIR: base,
	OPENCLAW_CONFIG_PATH: join(base, 'openclaw.json')
};
globalThis.fetch = async () => {
	throw new Error('Offline');
};
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const version = json(join(sdk, 'package.json')).version;
const { resolveSecretRefValues } = await import(join(sdk, 'dist/plugin-sdk/secret-ref-runtime.js'));
mkdirSync(join(base, 'node_modules'));
symlinkSync(sdk, join(base, 'node_modules/openclaw'), 'dir');

async function install(state, pkg) {
	const source = join(root, 'packages', pkg);
	const manifest = json(join(source, 'openclaw.plugin.json'));
	const rootDir = join(state, 'extensions', manifest.id);
	mkdirSync(rootDir, { recursive: true, mode: 0o700 });
	for (const file of [
		'package.json',
		'openclaw.plugin.json',
		'dist',
		...(pkg === 'vault' ? ['bin'] : [])
	])
		cpSync(join(source, file), join(rootDir, file), { recursive: true });
	const { default: entry } = await import(join(rootDir, 'dist/index.js'));
	assert.equal(entry.id, manifest.id);
	return { entry, record: { ...manifest, origin: 'global', rootDir } };
}

async function start({ entry, record }, stateDir, config) {
	const services = new Map(),
		tools = new Map(),
		actions = new Map(),
		hooks = new Map();
	const registerSessionAction = (a) => actions.set(a.id, a);
	const api = {
		id: entry.id,
		config,
		pluginConfig: config.plugins?.entries?.[entry.id]?.config ?? {},
		runtime: { config: { current: () => config }, state: { resolveStateDir: () => stateDir } },
		registerSessionAction,
		session: { controls: { registerSessionAction } },
		registerTool(factory, { name }) {
			assert.ok(!tools.has(name));
			tools.set(name, factory);
		},
		registerService(service) {
			assert.ok(!services.has(service.id));
			services.set(service.id, service);
		},
		resolvePath: () => record.rootDir,
		on(event, fn) {
			assert.ok(!hooks.has(event));
			hooks.set(event, fn);
		}
	};
	entry.register(api);
	assert.equal([...services.keys()].filter((id) => id === entry.id).length, 1);
	for (const service of services.values())
		await service.start({ stateDir, gatewayEvents: { emit() {} } });
	const tool = (name, ctx = { agentId: 'assistant', sessionKey: 'agent:assistant:main' }) =>
		tools.get(name)?.(ctx);
	const call = async (name, data, ctx) =>
		(await tool(name, ctx).execute('same-call-id', data)).details;
	async function stop() {
		for (const service of services.values()) await service.stop?.();
		if (entry.id === 'fredbot-work')
			(await import(join(record.rootDir, 'dist/plugin/runtime.js'))).resetWork();
		if (entry.id === 'fredbot-vault')
			(await import(join(record.rootDir, 'dist/plugin/runtime.js'))).resetVault();
	}
	return { tool, call, stop, actions, hooks };
}
const owner = {
	source: 'exec',
	pluginIntegration: { pluginId: 'falcon-vault', integrationId: 'falcon-vault' }
};
const original = {
	plugins: {
		allow: ['falcon-link', 'falcon-vault', 'other'],
		deny: ['falcon-work'],
		entries: {
			'falcon-link': { enabled: true, hooks: { allowConversationAccess: false } },
			'falcon-work': { enabled: false },
			'falcon-vault': { enabled: true },
			other: { config: { text: 'falcon-link' } }
		}
	},
	tools: {
		deny: ['falcon_work_*'],
		byProvider: { provider: { allow: ['falcon_link_accounts'] } },
		gatewayPolicy: { allow: ['falcon_vault'], actions: { falcon_vault: ['list', 'get'] } }
	},
	agents: {
		list: [
			{ id: 'assistant', tools: { deny: ['falcon-vault'], alsoAllow: ['falcon_link_status'] } }
		]
	},
	secrets: { providers: { company: owner, 'falcon-vault': owner }, defaults: { exec: 'company' } },
	models: {
		providers: {
			example: { apiKey: { source: 'exec', provider: 'company', id: 'Services/Example' } }
		}
	}
};
test('configuration migration preserves settings, denials, action ceilings, aliases and literal SecretRefs; reruns converge', () => {
	const next = migrateConfig(original);
	assert.deepEqual(next, migrateConfig(next));
	assert.equal(next.plugins.entries['fredbot-tools'].hooks.allowConversationAccess, false);
	assert.equal(next.plugins.entries['fredbot-work'].enabled, false);
	assert.deepEqual(next.plugins.allow, ['fredbot-tools', 'fredbot-vault', 'other']);
	assert.deepEqual(next.plugins.deny, ['fredbot-work']);
	assert.deepEqual(next.plugins.entries.other, original.plugins.entries.other);
	assert.equal(next.plugins.entries['falcon-link'], undefined);
	assert.deepEqual(next.agents.list[0].tools.deny, ['fredbot-vault']);
	assert.ok(next.tools.deny.includes('fredbot_work_ask'));
	assert.ok(next.tools.deny.includes('fredbot_work_goal'));
	assert.deepEqual(next.tools.byProvider.provider.allow, [
		'falcon_link_accounts',
		'fredbot_tools_accounts'
	]);
	assert.deepEqual(next.tools.gatewayPolicy.actions.fredbot_vault, ['list', 'get']);
	assert.deepEqual(next.tools.gatewayPolicy.actions.falcon_vault, ['list', 'get']);
	assert.deepEqual(next.models, original.models);
	assert.equal(next.secrets.defaults.exec, 'company');
	for (const alias of ['fredbot-vault', 'falcon-vault', 'company'])
		assert.deepEqual(next.secrets.providers[alias].pluginIntegration, {
			pluginId: 'fredbot-vault',
			integrationId: 'fredbot-vault'
		});
	assert.equal(original.secrets.providers.company.pluginIntegration.pluginId, 'falcon-vault');
	assert.deepEqual(migrateConfig({}), {});
	const unrelated = { agents: { list: [{ subagents: { delegateToolsTo: ['falcon-work'] } }] } };
	assert.deepEqual(migrateConfig(unrelated), unrelated);
});

test('OpenClaw expands exact plugin IDs but not globs into plugin grants across migration', async () => {
	// The host policy pipeline has no public SDK export. Locate its bundled function
	// without pinning the build hash or minified export key; fail if it moves.
	const dist = join(sdk, 'dist');
	const chunk = readdirSync(dist).find((file) => /^tool-policy-pipeline-.*\.mjs$/.test(file));
	assert.ok(chunk, 'Expected OpenClaw tool policy pipeline in ' + version);
	const pipeline = Object.values(await import(join(dist, chunk))).find(
		(fn) => fn.name === 'applyToolPolicyPipeline'
	);
	assert.ok(pipeline, 'Expected applyToolPolicyPipeline in ' + version);
	const visible = (policy, tools) =>
		pipeline({
			tools: [{ name: 'read' }, ...tools],
			toolMeta: (tool) => (tool.pluginId ? tool : undefined),
			steps: [{ label: 'tools.allow', policy }]
		}).map((tool) => tool.name);
	const before = [
		{ name: 'falcon_link_accounts', pluginId: 'falcon-link' },
		{ name: 'falcon_vault', pluginId: 'falcon-vault' },
		{ name: 'falcon_work_task', pluginId: 'falcon-work' }
	];
	const after = [
		{ name: 'falcon_link_accounts', pluginId: 'fredbot-tools' },
		{ name: 'fredbot_tools_accounts', pluginId: 'fredbot-tools' },
		{ name: 'falcon_vault', pluginId: 'fredbot-vault' },
		{ name: 'fredbot_vault', pluginId: 'fredbot-vault' },
		{ name: 'falcon_work_task', pluginId: 'fredbot-work' },
		{ name: 'fredbot_work_task', pluginId: 'fredbot-work' },
		{ name: 'fredbot_work_goal', pluginId: 'fredbot-work' }
	];
	for (const [rule, oldAccess, newAccess] of [
		['falcon-*', [], []],
		['falcon-vault', ['falcon_vault'], ['falcon_vault', 'fredbot_vault']],
		['falcon_work_*', ['falcon_work_task'], ['falcon_work_task', 'fredbot_work_task']]
	]) {
		const tools = { allow: ['read', rule] };
		assert.deepEqual(visible(tools, before), ['read', ...oldAccess]);
		assert.deepEqual(visible(migrateConfig({ tools }).tools, after), ['read', ...newAccess]);
	}
});

test('Gateway action rules normalize both names without dropping or widening conflicting ceilings', () => {
	const migrate = (actions) =>
		migrateConfig({ tools: { gatewayPolicy: { actions } } }).tools.gatewayPolicy.actions;
	const rules = migrate({ ' FALCON_VAULT ': ['list'], falcon_vault: ['list'], OTHER: ['read'] });
	assert.deepEqual(rules, { falcon_vault: ['list'], fredbot_vault: ['list'], OTHER: ['read'] });
	assert.deepEqual(migrate(rules), rules);
	for (const key of ['falcon_vault', 'Fredbot_Vault']) {
		assert.throws(
			() => migrate({ FALCON_VAULT: ['list'], [key]: ['retrieve'] }),
			/Conflicting Gateway/
		);
	}
});

test('Gateway narrows compiled action selectors and denies forbidden actions under both tool names', async () => {
	const { applyGatewayToolPolicy, createGatewayToolPolicyAssertion } = await import(
		join(sdk, 'dist/plugin-sdk/agent-harness-tool-runtime.js')
	);
	const state = mkdtempSync(join(base, 'policy-'));
	await externalDatabase(state);
	const config = migrateConfig({
		plugins: { entries: { 'falcon-work': {}, 'falcon-vault': {} } },
		tools: {
			gatewayPolicy: {
				allow: [
					'falcon_vault',
					'fredbot_work_goal',
					'falcon_work_task',
					'falcon_work_job',
					'falcon_work_ask',
					'falcon_work_plan'
				],
				actions: {
					FALCON_VAULT: ['list', 'get'],
					fredbot_work_goal: ['progress'],
					falcon_work_task: ['create'],
					Fredbot_Work_Job: ['create']
				}
			}
		}
	});
	for (const pkg of ['vault', 'work']) {
		const app = await start(await install(state, pkg), state, config);
		try {
			const cases =
				pkg === 'vault'
					? [['vault', ['list', 'get'], 'retrieve']]
					: [
							['work_goal', ['progress'], 'create'],
							['work_task', ['create'], 'complete'],
							['work_job', ['create'], 'retire'],
							['work_ask'],
							['work_plan']
						];
			for (const [suffix, allowed, denied] of cases) {
				for (const prefix of suffix === 'work_goal' ? ['fredbot'] : ['fredbot', 'falcon']) {
					const name = prefix + '_' + suffix;
					const tool = app.tool(name);
					if (pkg === 'work') {
						assert.equal(tool, undefined, 'retired operation ' + name);
						continue;
					}
					assert.equal(tool.name, name);
					const [restricted] = applyGatewayToolPolicy([tool], config);
					assert.ok(restricted, name);
					const action = restricted.parameters.properties.action;
					if (!allowed) {
						assert.equal(action, undefined);
						continue;
					}
					assert.equal(action.type, 'string');
					assert.deepEqual(action.enum, allowed);
					assert.ok(tool.parameters.properties.action.enum.includes(denied));
					const authorize = createGatewayToolPolicyAssertion(restricted, config);
					for (const action of allowed) assert.doesNotThrow(() => authorize({ action }));
					assert.throws(() => authorize({ action: denied }), /Gateway tool policy denies/);
				}
			}
		} finally {
			await app.stop();
		}
	}
});

test('offline candidate never overwrites source or prior output; rollback retains original settings and records', () => {
	const state = mkdtempSync(join(base, 'state-'));
	const src = join(state, 'openclaw.json'),
		out = join(state, 'candidate.json');
	writeFileSync(src, JSON.stringify(original));
	const run = (...args) =>
		execFileSync(process.execPath, [join(root, 'scripts/migrate.mjs'), '--state', state, ...args], {
			encoding: 'utf8',
			stdio: 'pipe'
		});
	assert.match(run(), /Dry run/);
	assert.ok(!existsSync(out));
	assert.doesNotMatch(run('--output', out), /Example|company/);
	assert.deepEqual(json(out), migrateConfig(original));
	assert.equal(statSync(out).mode & 0o777, 0o600);
	assert.throws(() => run('--output', out));
	assert.throws(() => run('--output', src));
	assert.deepEqual(json(src), original);
});

test('ambiguous ownership, conflicting stores and unsupported schemas stop the upgrade', () => {
	assert.throws(
		() => migrateConfig({ plugins: { entries: { 'falcon-link': {}, 'fredbot-tools': {} } } }),
		/Conflicting/
	);
	assert.throws(
		() => migrateConfig({ plugins: { installs: { 'falcon-vault': { source: 'clawhub' } } } }),
		/machine index/
	);
	assert.throws(
		() =>
			migrateConfig({
				secrets: { providers: { company: owner, 'fredbot-vault': { source: 'file' } } }
			}),
		/another provider/
	);
	for (const [previous, id] of [
		['falcon-work', 'fredbot-work'],
		['falcon-link', 'fredbot-tools'],
		['falcon-vault', 'fredbot-vault']
	]) {
		const state = mkdtempSync(join(base, 'state-'));
		for (const d of [previous, id]) mkdirSync(join(state, d));
		assert.throws(() => preflight(state), /Conflicting/);
	}
	const state = mkdtempSync(join(base, 'state-'));
	mkdirSync(join(state, 'falcon-work'));
	const file = join(state, 'falcon-work/work.db');
	const db = new DatabaseSync(file);
	db.exec('PRAGMA user_version=2');
	db.close();
	const before = readFileSync(file);
	assert.throws(() => preflight(state), /Unsupported database/);
	assert.deepEqual(readFileSync(file), before);
});

test(
	'fresh install with OpenClaw ' +
		version +
		': only Fredbot tools, one service per plugin and new state paths',
	async () => {
		const state = mkdtempSync(join(base, 'fresh-'));
		await externalDatabase(state);
		for (const [pkg, old, id] of [
			['link', 'falcon_link_accounts', 'fredbot_tools_accounts'],
			['vault', 'falcon_vault', 'fredbot_vault']
		]) {
			const installed = await install(state, pkg);
			const app = await start(installed, state, {});
			assert.ok(app.tool(id));
			assert.ok(!app.tool(old));
			assert.ok(existsSync(join(state, installed.entry.id)));
			await app.stop();
		}
	}
);

test('existing account, callback setup and ownership survive upgrade and restart; both names enforce private access', async () => {
	const state = mkdtempSync(join(base, 'upgrade-'));
	const dir = join(state, 'falcon-link');
	mkdirSync(dir);
	const account = {
		id: 'acct_fixture',
		provider: 'google',
		state: 'check_failed',
		email: 'user@example.com',
		owner: { kind: 'human', id: 'owner', name: 'Owner' },
		purpose: { kind: 'work' },
		requested: [],
		recorded_scopes: [],
		granted_scopes: null,
		checked_at: null
	};
	const accounts = join(dir, 'accounts.json');
	writeFileSync(accounts, JSON.stringify({ version: 1, accounts: [account] }));
	const provision = join(dir, 'provision.json');
	const provisioned = {
		callback: {
			url: 'https://callback.example',
			office: 'example',
			token_file: join(state, 'callback-token')
		}
	};
	writeFileSync(provision, JSON.stringify(provisioned));
	preflight(state);
	const installed = await install(state, 'link');
	for (const config of [{}, migrateConfig(original)]) {
		const app = await start(installed, state, config);
		for (const prefix of ['falcon_link', 'fredbot_tools']) {
			assert.deepEqual((await app.call(prefix + '_accounts', {})).accounts, [account]);
			await assert.rejects(
				app.call(
					prefix + '_accounts',
					{},
					{ agentId: 'assistant', sessionKey: 'agent:assistant:chat:group:sample' }
				),
				/not available/
			);
			assert.ok((await app.call(prefix + '_status', {})).integrations.length);
		}
		assert.equal(app.hooks.size, 1);
		await app.stop();
	}
	const retired = await start(installed, state, {
		plugins: { entries: { 'fredbot-tools': { config: { legacyTools: false } } } }
	});
	assert.ok(!retired.tool('falcon_link_accounts'));
	assert.ok(retired.tool('fredbot_tools_accounts'));
	await retired.stop();
	assert.ok(!existsSync(join(state, 'fredbot-tools')));
	assert.deepEqual(json(accounts).accounts, [account]);
	assert.deepEqual(json(provision), provisioned);
});

test(
	'OpenClaw ' +
		version +
		' executes old and new SecretRefs through one unchanged KDBX, lock and audit; old config remains restorable',
	async () => {
		const state = mkdtempSync(join(base, 'upgrade-'));
		const oldDir = join(state, 'falcon-vault');
		const value = 'synthetic-only';
		await externalDatabase(state, [['Services', 'Example', { Password: value }]]);
		const auditFile = join(oldDir, 'audit.db');
		const audit = new Audit(auditFile);
		audit.record({ actor: 'agent:assistant', action: 'before', outcome: 'ok' });
		audit.close();
		const database = () => ['passwords.kdbx', 'vault.key'].map((f) => readFileSync(join(state, f)));
		const before = database();
		preflight(state);
		const installed = await install(state, 'vault');
		const config = migrateConfig(original);
		const { vaultProviders } = await import(join(installed.record.rootDir, 'dist/store/usages.js'));
		assert.equal(vaultProviders(config, installed.entry.id)[0], 'fredbot-vault');
		for (let i = 0; i < 2; i++) {
			const app = await start(installed, state, config);
			const list = await app.call('fredbot_vault', { action: 'list' });
			assert.deepEqual(list, await app.call('falcon_vault', { action: 'list' }));
			for (const name of ['fredbot_vault', 'falcon_vault'])
				await assert.rejects(app.call(name, { action: 'list' }, {}), /calling agent/);
			const overview = await app.actions.get('browse').handler({
				pluginId: installed.entry.id,
				actionId: 'browse',
				payload: { view: 'overview' },
				client: { scopes: ['operator.read'] }
			});
			assert.equal(overview.result.provider_alias, 'fredbot-vault');
			const { currentVault } = await import(
				join(installed.record.rootDir, 'dist/plugin/runtime.js')
			);
			assert.equal((await currentVault()).vault.lockFile, join(oldDir, 'vault.lock'));
			const migrated = structuredClone(config);
			migrated.secrets.providers['falcon-vault'].pluginIntegration.integrationId = 'falcon-vault';
			const refs = [
				original.models.providers.example.apiKey,
				{ source: 'exec', provider: 'falcon-vault', id: 'Services/Example' },
				{ source: 'exec', provider: 'fredbot-vault', id: list.entries[0].reference }
			];
			const result = await resolveSecretRefValues(refs, {
				config: migrated,
				env: { OPENCLAW_STATE_DIR: state },
				manifestRegistry: { plugins: [installed.record] }
			});
			assert.equal(result.size, 3);
			assert.ok([...result.values()].every((v) => v === value));
			await app.stop();
		}
		assert.deepEqual(database(), before);
		assert.ok(!existsSync(join(state, 'fredbot-vault')));
		const history = new DatabaseSync(auditFile, { readOnly: true });
		assert.equal(
			history.prepare('SELECT action FROM events ORDER BY id LIMIT 1').get().action,
			'before'
		);
		assert.equal(
			history.prepare("SELECT count(*) AS n FROM events WHERE actor='resolver'").get().n,
			6
		);
		history.close();
	}
);

test(
	'OpenClaw ' +
		version +
		' preserves the old Work database byte for byte across restarts without exposing its tools',
	async () => {
		const state = mkdtempSync(join(base, 'work-'));
		const dir = join(state, 'falcon-work');
		mkdirSync(dir);
		const dbFile = join(dir, 'work.db');

		const db = new DatabaseSync(dbFile);
		db.exec(
			'CREATE TABLE project(id,title,outcome,created_at,updated_at,version);PRAGMA user_version=100'
		);
		db.exec(
			"INSERT INTO project(id,title,outcome,created_at,updated_at,version) VALUES('preview','Review preview','Preview only','2026-01-01','2026-01-01',1)"
		);
		db.close();
		const bytes = readFileSync(dbFile);
		const old = { plugins: { entries: { 'falcon-work': { enabled: true } } } };
		writeFileSync(join(state, 'openclaw.json'), JSON.stringify(old));
		preflight(state);
		const backup = join(base, 'before-upgrade');
		cpSync(state, backup, { recursive: true });
		const next = migrateConfig(old);
		const installed = await install(state, 'work');
		for (let i = 0; i < 2; i++) {
			const app = await start(installed, state, next);
			try {
				assert.ok(app.tool('fredbot_work_read'));
				assert.ok(!app.tool('falcon_work_read'));
				assert.ok(!app.tool('fredbot_work_goal'));
				assert.equal((await app.call('fredbot_work_read', { view: 'home' })).goals.length, 0);
				assert.deepEqual(readFileSync(dbFile), bytes);
			} finally {
				await app.stop();
			}
		}
		assert.ok(!existsSync(join(state, 'fredbot-work')));
		const upgraded = new DatabaseSync(dbFile, { readOnly: true });
		assert.equal(upgraded.prepare('PRAGMA user_version').get().user_version, 100);
		upgraded.close();
		const restored = join(base, 'restored');
		cpSync(backup, restored, { recursive: true });
		assert.deepEqual(json(join(restored, 'openclaw.json')), old);
		const prior = new DatabaseSync(join(restored, 'falcon-work/work.db'), { readOnly: true });
		assert.equal(prior.prepare('PRAGMA user_version').get().user_version, 100);
		assert.equal(
			prior.prepare("SELECT title FROM project WHERE id='preview'").get().title,
			'Review preview'
		);
		prior.close();
	}
);
