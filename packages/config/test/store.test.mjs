import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SwitchStore } from '../dist/store.js';

test('every agent defaults off and switch state is saved per agent', () => {
	const dir = mkdtempSync(join(tmpdir(), 'fredbot-config-store-'));
	const store = new SwitchStore(dir);
	assert.equal(store.isEnabled('alpha'), false);
	assert.equal(store.isEnabled('beta'), false);
	assert.deepEqual(store.snapshot(), {});

	store.set('alpha', true);
	assert.equal(store.isEnabled('alpha'), true);
	assert.equal(store.isEnabled('beta'), false);
	assert.deepEqual(store.snapshot(), { alpha: true });

	const restarted = new SwitchStore(dir);
	assert.equal(restarted.isEnabled('alpha'), true);
	assert.equal(restarted.isEnabled('beta'), false);

	restarted.set('alpha', false);
	assert.equal(restarted.isEnabled('alpha'), false);
	assert.deepEqual(new SwitchStore(dir).snapshot(), {});
});

test('a missing or corrupt switches file leaves every agent off', () => {
	const dir = mkdtempSync(join(tmpdir(), 'fredbot-config-store-'));
	writeFileSync(join(dir, 'switches.json'), '{not json');
	assert.equal(new SwitchStore(dir).isEnabled('alpha'), false);
});
