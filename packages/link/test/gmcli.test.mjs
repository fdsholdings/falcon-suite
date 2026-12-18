import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { LinkService } from '../dist/service.js';

const fake = `#!${process.execPath}
import fs from 'node:fs';const argv=process.argv,root=process.env.GM_TEST,store=process.env.GMCLI_STORE;
const emit=o=>console.log(JSON.stringify(o));
if(argv.includes('version'))console.log('gmcli v1.3.1');
else if(argv.includes('auth')){
 fs.mkdirSync(store,{recursive:true});
 emit({event:'browser_ready',target_id:'A'.repeat(32),devtools_socket:argv.at(-1)});
 const interval=setInterval(()=>{
 if(fs.existsSync(root+'/emoji')){fs.unlinkSync(root+'/emoji');emit({event:'emoji',emoji:'🌊'})}
 if(fs.existsSync(root+'/confirm')){
 fs.renameSync(root+'/confirm',store+'/session.json');emit({event:'complete'});clearInterval(interval);
 }
 },20);
}else if(argv.includes('doctor')){
 const dir=argv[argv.indexOf('--store')+1];
 emit({account:fs.readFileSync(dir+'/session.json','utf8'),paired:true,store_opens:true,health_status:'unknown'});process.exitCode=1;
}else if(argv.includes('--follow')){
 fs.writeFileSync(store+'/sync','started');setInterval(()=>{},500);
}`;
async function until(fn) {
	for (let i = 0; i < 200; i++) {
		if (fn()) return;
		await sleep(25);
	}
	assert.fail('timed out');
}
test('Google Messages: viewer ownership, emoji, follow, reconnect identity and cancellation', async () => {
	const root = fs.mkdtempSync(path.join(tmpdir(), 'gm-test-')),
		old = process.env.PATH;
	process.env.GM_TEST = root;
	process.env.PATH = root + ':' + old;
	fs.writeFileSync(root + '/gmcli', fake, { mode: 0o700 });
	const l = new LinkService(root + '/state');
	try {
		const input = {
			provider: 'gmcli',
			owner: { kind: 'human', id: 'test', name: 'Test' },
			purpose: { kind: 'personal' },
			permissions: []
		};
		const start = async (account_id) => {
			const login = await l.start({ ...input, account_id }, 'test');
			assert.equal(login.state, 'awaiting_consent', login.message);
			const status = () => l.login(login.id, 'test');
			await until(() => status().browser);
			assert.doesNotMatch(JSON.stringify(status()), /socket|target|view\.sock/);
			await assert.rejects(l.pairBrowser(login.id, 'other', { kind: 'frame' }), /Login not found/);
			fs.writeFileSync(root + '/emoji', '');
			await until(() => status().code === '🌊');
			await assert.rejects(l.pairBrowser(login.id, 'test', { kind: 'frame' }), /closed/);
			return status;
		};
		const status = await start();
		fs.writeFileSync(root + '/confirm', 'person@example.org');
		await until(() => status().state === 'connected');
		const id = status().account_id;
		const inv = await l.invocation(id);
		assert.match(inv.command_prefix, /--read-only/);
		const store = inv.environment.GMCLI_STORE;
		await until(() => fs.existsSync(store + '/sync'));
		fs.writeFileSync(store + '/archive', 'original');
		const wrong = await start(id);
		fs.writeFileSync(root + '/confirm', 'other@example.org');
		await until(() => wrong().state === 'failed');
		assert.equal(fs.readFileSync(store + '/session.json', 'utf8'), 'person@example.org');
		const again = await start(id);
		fs.writeFileSync(root + '/confirm', 'person@example.org');
		await until(() => again().state === 'connected');
		assert.equal(fs.readFileSync(store + '/archive', 'utf8'), 'original');
		const cancel = await start();
		l.cancel(cancel().id, 'test');
		assert.equal(cancel().state, 'cancelled');
		await l.remove(id);
		assert.ok(!fs.existsSync(store));
	} finally {
		l.stop();
		process.env.PATH = old;
		delete process.env.GM_TEST;
		fs.rmSync(root, { force: true, recursive: true });
	}
});

import { interact } from '../dist/providers/gmcli/viewer.js';
test('browser limits input to the sign-in page and checks navigation before returning a frame', async () => {
	let url = 'https://accounts.google.com/AccountChooser';
	const calls = [];
	const call = async (method, params) => {
		calls.push({ method, params });
		if (method === 'Page.getFrameTree') return { frameTree: { frame: { url } } };
		if (method === 'Page.getLayoutMetrics')
			return { cssVisualViewport: { clientWidth: 640, clientHeight: 400 } };
		if (method === 'Page.captureScreenshot') return { data: 'test' };
		if (method === 'Input.insertText') url = 'https://accounts.google.com.example.org/';
	};
	assert.deepEqual(await interact(call, { kind: 'click', x: 0.25, y: 0.5 }), { image: 'test' });
	assert.deepEqual(
		calls
			.filter((c) => c.method === 'Input.dispatchMouseEvent')
			.map((c) => [c.params.type, c.params.x, c.params.y]),
		[
			['mousePressed', 160, 200],
			['mouseReleased', 160, 200]
		]
	);
	await assert.rejects(interact(call, { kind: 'Runtime.evaluate' }));
	await assert.rejects(interact(call, { kind: 'key', key: 'F12' }));
	await assert.rejects(interact(call, { kind: 'text', text: 'test' }), /Outside sign-in/);
	await assert.rejects(interact(call, { kind: 'frame' }), /Outside sign-in/);
	assert.equal(calls.filter((c) => c.method === 'Page.captureScreenshot').length, 1);
});
