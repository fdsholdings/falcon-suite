import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callbackPage } from '../src/page.ts';

test('each callback outcome shows the Tools brand and retains the static response policy', async () => {
	for (const outcome of ['received', 'cancelled', 'expired']) {
		const response = await callbackPage(outcome, { 'Cache-Control': 'no-store' });
		assert.equal(response.status, outcome === 'expired' ? 400 : 200);
		assert.equal(response.headers.get('Cache-Control'), 'no-store');
		assert.match(response.headers.get('Content-Security-Policy'), /default-src 'none'/);
		const html = await response.text();
		assert.match(html, /<title>[^<]+ · Fredbot Tools<\/title>/);
		assert.match(html, /<div class="brand">Fredbot Tools<\/div>/);
		assert.doesNotMatch(html, /<script/i);
	}
});
