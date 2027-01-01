import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

test('provisioning fills missing CLI keyring variables from the Office key, never overwrites one, and refuses a new key for existing accounts', async () => {
	const root = await mkdtemp(path.join(tmpdir(), 'link-provision-'));
	try {
		const dir = path.join(root, 'fredbot-tools'),
			config = path.join(root, 'openclaw.json'),
			input = path.join(root, 'input.json');
		const key = 'private-test-key-not-for-output';
		await mkdir(dir);
		await writeFile(
			config,
			JSON.stringify({ env: { vars: { FALCON_LINK_KEYRING_PASSWORD: key, UNRELATED: 'keep' } } })
		);
		await writeFile(input, '{}');
		await writeFile(
			path.join(root, 'openclaw'),
			`#!${process.execPath}
const fs=require('fs');const p=process.env.OPENCLAW_CONFIG_PATH,c=JSON.parse(fs.readFileSync(p));for(const entry of JSON.parse(fs.readFileSync(process.argv.at(-1)))){const keys=entry.path.split('.');let o=c;for(const k of keys.slice(0,-1))o=o[k]??={};o[keys.at(-1)]=entry.value;}fs.writeFileSync(p,JSON.stringify(c));`,
			{ mode: 0o700 }
		);
		const args = [fileURLToPath(new URL('../scripts/provision.mjs', import.meta.url)), dir, input];
		const env = {
			...process.env,
			OPENCLAW_CONFIG_PATH: config,
			PATH: root + path.delimiter + process.env.PATH
		};
		for (let i = 0; i < 2; i++) {
			const output = execFileSync(process.execPath, args, { env, encoding: 'utf8' });
			assert.ok(!output.includes(key));
			const c = JSON.parse(await readFile(config, 'utf8'));
			assert.equal(c.env.vars.GOG_KEYRING_PASSWORD, key);
			assert.equal(c.env.vars.M365CLI_KEYRING_PASSWORD, key);
			assert.equal(c.env.vars.FALCON_LINK_KEYRING_PASSWORD, key);
			assert.equal(c.env.vars.UNRELATED, 'keep');
			assert.equal(c.plugins.entries['fredbot-tools'].hooks.allowConversationAccess, true);
		}
		const different = JSON.parse(await readFile(config, 'utf8'));
		different.env.vars.GOG_KEYRING_PASSWORD = 'different-existing-key';
		await writeFile(config, JSON.stringify(different));
		execFileSync(process.execPath, args, { env, stdio: 'pipe' });
		assert.deepEqual(JSON.parse(await readFile(config, 'utf8')), different);
		const missing = { env: { vars: { GOG_KEYRING_PASSWORD: key } } };
		await writeFile(config, JSON.stringify(missing));
		await writeFile(
			path.join(dir, 'accounts.json'),
			JSON.stringify({
				version: 1,
				accounts: [{ id: 'acct_x', provider: 'microsoft', state: 'connected' }]
			})
		);
		assert.throws(() => execFileSync(process.execPath, args, { env, stdio: 'pipe' }));
		assert.deepEqual(JSON.parse(await readFile(config, 'utf8')), missing);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test('upgraded provisioning reuses the original directory without changing disabled access or existing keys', async (t) => {
	const state = await mkdtemp(path.join(tmpdir(), 'tools-migration-'));
	t.after(() => rm(state, { recursive: true, force: true }));
	const legacy = path.join(state, 'falcon-link'),
		current = path.join(state, 'fredbot-tools');
	await mkdir(legacy);
	const config = path.join(state, 'openclaw.json'),
		input = path.join(state, 'input.json');
	const settings = {
		plugins: {
			entries: { 'fredbot-tools': { enabled: false, hooks: { allowConversationAccess: false } } }
		},
		env: {
			vars: {
				GOG_KEYRING_PASSWORD: 'fixture-google',
				M365CLI_KEYRING_PASSWORD: 'fixture-microsoft'
			}
		}
	};
	await writeFile(config, JSON.stringify(settings));
	await writeFile(
		path.join(legacy, 'provision.json'),
		JSON.stringify({ microsoft_tenant: 'tenant.example' })
	);
	await writeFile(input, '{}');
	const run = () =>
		execFileSync(
			process.execPath,
			[fileURLToPath(new URL('../scripts/provision.mjs', import.meta.url)), current, input],
			{ env: { PATH: state, OPENCLAW_CONFIG_PATH: config }, stdio: 'pipe' }
		);
	run();
	assert.deepEqual(JSON.parse(await readFile(config, 'utf8')), settings);
	assert.equal(
		JSON.parse(await readFile(path.join(legacy, 'provision.json'), 'utf8')).microsoft_tenant,
		'tenant.example'
	);
	await mkdir(current);
	assert.throws(run, /Conflicting/);
});
