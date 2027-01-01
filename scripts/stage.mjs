#!/usr/bin/env node
// Stage a package for one release channel, build it, and (optionally) publish it to ClawHub.
//
//   node scripts/stage.mjs work preview 5.0.0-preview.1            # stage + build + validate + dry run
//   node scripts/stage.mjs work preview 5.0.0-preview.1 --publish  # ...and publish
//   node scripts/stage.mjs vault production 1.3.0                  # the production channel
//
// Each package is one ClawHub listing; the channel is a tag on it. Both channels publish the same
// identity (plugin id, display name, npm name). Preview releases are prereleases tagged `preview`
// (`clawhub:<package>@preview`); production releases are tagged `latest`, which is what a plain
// `clawhub:<package>` install resolves. The staged copy lives in .stage/ (gitignored) inside the
// repository, so the workspace's node_modules still resolve. The source tree is never edited.
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const [pkgName, channel, version, ...flags] = process.argv.slice(2);
const publish = flags.includes('--publish');
const check = flags.includes('--check');
const IDENTITIES = {
	work: { id: 'fredbot-work', name: 'Fredbot Work', legacy: 'falcon-work' },
	link: { id: 'fredbot-tools', name: 'Fredbot Tools', legacy: 'falcon-link' },
	vault: { id: 'fredbot-vault', name: 'Fredbot Vault', legacy: 'falcon-vault' },
	config: { id: 'fredbot-config', name: 'Fredbot Config' }
};
// The ClawHub tag each channel publishes, and the versions it accepts.
const CHANNELS = {
	preview: { tag: 'preview', version: /^\d+\.\d+\.\d+-preview\.\d+$/, rule: 'X.Y.Z-preview.N' },
	production: { tag: 'latest', version: /^\d+\.\d+\.\d+$/, rule: 'X.Y.Z, no pre-release suffix' }
};
const identity = IDENTITIES[pkgName];
const release = CHANNELS[channel];
if (
	!Object.hasOwn(IDENTITIES, pkgName) ||
	!Object.hasOwn(CHANNELS, channel) ||
	flags.length > 1 ||
	(flags.length && !publish && !check) ||
	!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version ?? '')
) {
	console.error(
		'Usage: stage.mjs <work|vault|link|config> <preview|production> <semver> [--check|--publish]'
	);
	process.exit(2);
}
if (!release.version.test(version)) {
	console.error(`${channel} versions are ${release.rule}`);
	process.exit(2);
}

const run = (cmd, args, cwd, env = {}) =>
	execFileSync(cmd, args, { cwd, stdio: 'inherit', env: { ...process.env, ...env } });
const out = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8' }).trim();

if (!check && out('git', ['status', '--porcelain', '--untracked-files=no'], root)) {
	console.error('Commit your changes first: a release is built from a clean, pushed commit.');
	process.exit(1);
}
const commit = check ? null : out('git', ['rev-parse', 'HEAD'], root);

const source = path.join(root, 'packages', pkgName);
const stage = path.join(root, '.stage', identity.id);
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
cpSync(source, stage, {
	recursive: true,
	filter: (p) => !/(^|\/)(node_modules|dist|seed)(\/|$)/.test(path.relative(source, p))
});

// The package's own dependencies (npm may not hoist them to the workspace root).
if (existsSync(path.join(source, 'node_modules')))
	symlinkSync(path.join(source, 'node_modules'), path.join(stage, 'node_modules'), 'dir');

// Never replace the identity module: Config has a separately versioned Agent Loop,
// and migration-aware plugins also export legacy ids. Validate, don't repair, names.
const npm = '@fdsouvenir/' + identity.id;
const srcFile = path.join(stage, 'src', 'identity.ts');
const src = readFileSync(srcFile, 'utf8');
const pkgFile = path.join(stage, 'package.json');
const manifestPath = path.join(stage, 'openclaw.plugin.json');
const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'));
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const versionLine = `export const PLUGIN_VERSION = '${pkg.version}';`;
if (
	pkg.name !== npm ||
	manifest.id !== identity.id ||
	manifest.name !== identity.name ||
	manifest.version !== pkg.version ||
	!src.includes(`export const PLUGIN_ID = '${identity.id}';`) ||
	!src.includes(versionLine)
)
	throw new Error('Release identities or source versions disagree.');
writeFileSync(srcFile, src.replace(versionLine, `export const PLUGIN_VERSION = '${version}';`));
pkg.version = version;
manifest.version = version;
delete manifest.controlUi;
writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n');
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

// Use the package-local SDK, including Config's newer SDK. Never fetch a missing tool.
const env = { OPENCLAW_STATE_DIR: path.join(root, '.openclaw-build'), npm_config_offline: 'true' };
run('npm', ['run', 'build'], stage, env);
run('npm', ['run', 'validate'], stage, env);
const built = JSON.parse(readFileSync(manifestPath, 'utf8'));
const constants = await import(path.join(stage, 'dist', 'identity.js'));
if (
	built.id !== identity.id ||
	built.name !== identity.name ||
	built.version !== version ||
	constants.PLUGIN_ID !== identity.id ||
	constants.PLUGIN_VERSION !== version ||
	(identity.legacy && !built.legacyPluginIds?.includes(identity.legacy)) ||
	(pkgName === 'config' &&
		(!constants.AGENT_LOOP_VERSION || !src.includes(constants.AGENT_LOOP_VERSION)))
)
	throw new Error('Staged plugin lost its identity, compatibility alias or version.');
const packed = JSON.parse(
	out('npm', ['pack', '--dry-run', '--ignore-scripts', '--offline', '--json'], stage)
);
// npm 12 keys results by package; earlier clients return an array.
const archive = Array.isArray(packed) ? packed[0] : packed[npm];
const files = new Set(archive.files.map((f) => f.path));
for (const file of [
	'openclaw.plugin.json',
	'dist/index.js',
	built.controlUi.entry,
	...(built.controlUi.styles ?? []),
	...(pkgName === 'vault' ? ['bin/resolve-secrets.mjs', 'dist/resolver.js'] : []),
	...(pkgName === 'link' ? ['scripts/provision.mjs'] : [])
])
	if (!files.has(file)) throw new Error(`Missing packaged file: ${file}`);
if (identity.legacy) {
	const tools = new Set(built.contracts.tools);
	const prefix = identity.legacy.replace('-', '_');
	const expected = {
		link: ['_accounts', '_status'],
		vault: [''],
		work: []
	}[pkgName];
	if (
		pkgName === 'work' &&
		(tools.size !== 1 ||
			!tools.has('fredbot_work_read') ||
			!built.contracts.conversationAccess?.includes('read'))
	)
		throw Error('Work requires private conversation reading and only the read tool.');
	for (const suffix of expected)
		if (!tools.has(prefix + suffix) || !tools.has(identity.id.replace('-', '_') + suffix))
			throw new Error('Missing compatibility tool pair for ' + identity.id);
	if (
		pkgName === 'vault' &&
		(!built.secretProviderIntegrations[identity.id] ||
			!built.secretProviderIntegrations[identity.legacy])
	)
		throw new Error('Missing Vault provider integration.');
}
if (archive.name !== npm || archive.version !== version)
	throw new Error('Incorrect package archive identity');
console.log(`Checked ${npm}@${version} (${release.tag}).`);
if (check) process.exit(0);

// A release must also pass the suite-level migration gate, not just compile.
if (publish) {
	run('npm', ['run', 'test:migration'], root, env);
}
const args = [
	'package',
	'publish',
	stage,
	'--family',
	'code-plugin',
	'--name',
	npm,
	'--display-name',
	identity.name,
	'--version',
	version,
	'--source-repo',
	'fdsholdings/fredbot-suite',
	'--source-commit',
	commit,
	'--source-path',
	`packages/${pkgName}`,
	// Only this channel's tag: a preview never moves `latest`, so plain installs stay on production.
	'--tags',
	release.tag
];
run('clawhub', [...args, '--dry-run'], root);
// --wait: a release only exists once ClawHub's security scan finishes; without waiting, a
// submission can sit unpublished with no way to see it.
if (publish) run('clawhub', [...args, '--wait', '--wait-timeout', '1200'], root);
else console.log('\nDry run only. Re-run with --publish to publish.');
