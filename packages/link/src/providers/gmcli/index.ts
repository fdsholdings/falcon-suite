import { spawn } from 'node:child_process';
import {
	mkdtempSync,
	mkdirSync,
	renameSync,
	rmSync,
	existsSync,
	copyFileSync,
	chmodSync
} from 'node:fs';
import path from 'node:path';
import { accountHome, isolatedEnvironment, runRaw } from '../../cli.js';
import type { Account } from '../../model.js';
import { PublicError, type Host, type ProviderModule } from '../types.js';
import ui from './ui.js';
const store = (dir: string, a: Account) => path.join(accountHome(dir, a.id), 'gmcli');
const session = (dir: string) => path.join(dir, 'session.json');
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";

async function doctor(h: Host, a: Account, root: string) {
	// doctor can exit nonzero on a fresh pairing before the first sync.
	const out = await runRaw(h.tool(a), ['--store', root, '--json', 'doctor'], h.env(a), 30000);
	const d = JSON.parse(out.stdout);
	if (
		d?.paired !== true ||
		d.store_opens !== true ||
		typeof d.account !== 'string' ||
		!/^[-a-zA-Z0-9_.+@]{1,254}$/.test(d.account)
	)
		throw new PublicError(
			'gmcli_unpaired',
			'Google Messages pairing could not be verified. Pair again.'
		);
	if (a.provider_id && a.provider_id !== d.account)
		throw new PublicError(
			'gmcli_mismatch',
			'Pair the original Google Messages account or add a separate account.'
		);
	return d;
}
const gmcli: ProviderModule = {
	ui,
	tool: {
		binary: 'gmcli',
		minimum: '1.3.1',
		source: {
			kind: 'github',
			repo: 'fdsouvenir/gmcli',
			archive: 'gmcli',
			checksums: 'checksums.txt'
		},
		version_args: ['version'],
		version_prefix: 'gmcli '
	},
	skills: { repo: 'fdsouvenir/gmcli', branch: 'v1.3.1', path: 'skills', prefix: 'gmcli-' },
	methods: ['browser_viewer'],
	readiness: () => ({ state: 'ready', message: '' }),
	discover: async () => [],
	environment(dir, a) {
		return { ...isolatedEnvironment(dir, a.id), GMCLI_STORE: store(dir, a) };
	},
	async start(h, l, a, stage) {
		Object.assign(stage, {
			code: 'gmcli_start',
			message: 'Could not start Google Messages sign-in. Check Chrome and Xvfb.'
		});
		const root = store(h.dir, a);
		mkdirSync(root, { recursive: true, mode: 0o700 });
		const tool = h.tool(a),
			env = h.env(a);
		// Keep the socket path short enough for Linux and isolate every browser session.
		const tmp = mkdtempSync('/tmp/link-gm-'),
			socket = path.join(tmp, 'view.sock');
		const pending = path.join(root, 'pair-' + l.id);
		const child = spawn(tool, ['--store', pending, '--json', 'auth', '--devtools-socket', socket], {
			env: { ...env, DISPLAY: undefined, WAYLAND_DISPLAY: undefined, GMCLI_STORE: pending },
			stdio: ['ignore', 'pipe', 'ignore']
		});
		l.child = child;
		l.state = 'awaiting_consent';
		l.message = 'Opening the Google sign-in browser…';
		let buffer = '',
			complete = false;
		child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
			buffer += chunk;
			if (buffer.length > 65536) {
				child.kill();
				return;
			}
			const lines = buffer.split('\n');
			buffer = lines.pop()!;
			for (const line of lines) {
				if (l.state !== 'awaiting_consent') return;
				let e;
				try {
					e = JSON.parse(line);
				} catch {
					continue;
				}
				if (
					e?.event === 'browser_ready' &&
					e.devtools_socket === socket &&
					typeof e.target_id === 'string' &&
					/^[a-fA-F0-9]{32}$/.test(e.target_id)
				) {
					l.viewer = { socket, target: e.target_id };
					l.message = 'Sign in to Google in the private browser below.';
				} else if (['signed_in', 'validating', 'emoji', 'complete'].includes(e?.event)) {
					delete l.viewer;
					l.message = 'Waiting for Google Messages…';
					if (e.event === 'emoji' && typeof e.emoji === 'string' && e.emoji.length <= 32) {
						l.code = e.emoji;
						l.message = 'Tap the matching emoji in Google Messages on your phone.';
					}
					if (e.event === 'complete') complete = true;
				}
			}
		});
		child.on('error', () => {
			complete = false;
		});
		child.once('close', async (code) => {
			delete l.viewer;
			l.code = null;
			try {
				if (l.state !== 'awaiting_consent') return;
				if (code !== 0 || !complete)
					throw new PublicError(
						'gmcli_pair',
						'Pairing ended before confirmation. Check Chrome, Xvfb and your phone, then try again.'
					);
				l.state = 'verifying';
				l.message = 'Checking the paired account…';
				await doctor(h, l.prior ?? a, pending);
				await h.pause(a.id);
				// Only replace credentials. Preserve the SQLite archive and media on reconnect.
				const previous = path.join(pending, 'previous.json'),
					had = existsSync(session(root));
				if (had) copyFileSync(session(root), previous);
				chmodSync(session(pending), 0o600);
				renameSync(session(pending), session(root));
				try {
					await h.check(a.id, true);
				} catch (err) {
					if (had) renameSync(previous, session(root));
					else rmSync(session(root), { force: true });
					throw err;
				}
				l.state = 'connected';
				l.message = 'Google Messages paired.';
			} catch (err) {
				if (err instanceof PublicError) h.fail(l, err.message, err.code);
				else
					h.fail(
						l,
						'Unable to confirm the Google Messages session. Try pairing again.',
						'gmcli_check'
					);
			} finally {
				for (const dir of [tmp, pending])
					try {
						rmSync(dir, { recursive: true, force: true });
					} catch {}
			}
		});
	},
	async verify(h, a) {
		const d = await doctor(h, a, store(h.dir, a));
		a.provider_id = d.account;
		a.archive_health =
			typeof d.health_status === 'string' && /^[a-z_-]{1,40}$/.test(d.health_status)
				? d.health_status
				: 'unknown';
		const t = Date.parse(d.last_sync_activity_time);
		a.last_sync_activity = t > 0 ? new Date(t).toISOString() : undefined;
	},
	async remove(h, a) {
		rmSync(store(h.dir, a), { recursive: true, force: true });
	},
	follow: (h, a) => ({ args: ['sync', '--follow'], env: h.env(a) }),
	async invocation(h, a) {
		const file = store(h.dir, a),
			executable = h.tool(a);
		return {
			account: a,
			executable,
			arguments: ['--read-only'],
			environment: { GMCLI_STORE: file },
			inherited_environment: [],
			command_prefix: 'env GMCLI_STORE=' + quote(file) + ' ' + quote(executable) + ' --read-only',
			requested_scopes: null,
			granted_scopes: null
		};
	},
	identified: (a) => !!a.provider_id,
	brief: {
		heading: 'gmcli',
		identity: (a) => a.provider_id || 'Google Messages',
		scopes: () => 'Local messages and contacts',
		note: 'Fredbot Tools supervises gmcli sync --follow. The account command_prefix selects GMCLI_STORE and requests --read-only. This flag is overridable.'
	}
};
export default gmcli;
