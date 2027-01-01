import { lstatSync } from 'node:fs';
import path from 'node:path';
import { PLUGIN_ID, LEGACY_ID } from './identity.js';

// The account registry contains paths into its sibling CLI stores. Never move it in isolation.
export function toolsDirectory(stateDir: string): string {
	if (!path.isAbsolute(stateDir)) throw new Error('The state directory must be absolute.');
	const dirs = [PLUGIN_ID, LEGACY_ID].map((id) => path.join(stateDir, id));
	const present = dirs.filter((dir) => {
		const entry = lstatSync(dir, { throwIfNoEntry: false });
		if (entry && !entry.isDirectory()) throw new Error('Invalid Fredbot Tools state directory.');
		return entry;
	});
	if (present.length > 1)
		throw new Error(
			'Conflicting Fredbot Tools stores. Restore a single state directory before starting.'
		);
	return present[0] ?? dirs[0];
}
