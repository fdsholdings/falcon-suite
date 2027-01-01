import { lstatSync } from 'node:fs';
import path from 'node:path';
import { LEGACY_ID } from '../identity.js';
import { DATA_DIR } from './paths.js';

// Invoked by both processes before taking the lock. Never split the lock or history.
export function vaultDirectory(stateDir: string): string {
	if (!path.isAbsolute(stateDir)) throw new Error('The state directory must be absolute.');
	const dirs = [DATA_DIR, LEGACY_ID].map((id) => path.join(stateDir, id));
	const present = dirs.filter((dir) => {
		const entry = lstatSync(dir, { throwIfNoEntry: false });
		if (entry && !entry.isDirectory()) throw new Error('Invalid Fredbot Vault state directory.');
		return entry;
	});
	if (present.length > 1)
		throw new Error(
			'Conflicting Fredbot Vault stores. Restore a single state directory before starting.'
		);
	return present[0] ?? dirs[0];
}
