import fs from 'node:fs';
import path from 'node:path';

type SwitchesFile = {
	version?: number;
	switches?: Record<string, unknown>;
};

/**
 * Per-agent switches. Every agent is off unless its id appears with true in
 * switches.json. State lives in the plugin's own state directory.
 */
export class SwitchStore {
	readonly file: string;
	private switches = new Map<string, boolean>();

	constructor(private readonly dir: string) {
		this.file = path.join(dir, 'switches.json');
		this.load();
	}

	private load(): void {
		try {
			const raw = fs.readFileSync(this.file, 'utf8');
			const parsed = JSON.parse(raw) as SwitchesFile;
			const entries = parsed?.switches;
			if (entries && typeof entries === 'object') {
				for (const [id, value] of Object.entries(entries)) {
					if (typeof id === 'string' && id.length > 0 && value === true)
						this.switches.set(id, true);
				}
			}
		} catch {
			// Missing or unreadable file means every agent stays off.
			this.switches = new Map();
		}
	}

	isEnabled(agentId: string): boolean {
		return this.switches.get(agentId) === true;
	}

	/** Snapshot of agents switched on; an absent id is off. */
	snapshot(): Record<string, boolean> {
		const out: Record<string, boolean> = {};
		for (const id of [...this.switches.keys()].sort()) out[id] = true;
		return out;
	}

	set(agentId: string, enabled: boolean): void {
		const next = new Map(this.switches);
		if (enabled) next.set(agentId, true);
		else next.delete(agentId);
		this.save(next);
		this.switches = next;
	}

	private save(switches: Map<string, boolean>): void {
		fs.mkdirSync(this.dir, { recursive: true });
		const json: SwitchesFile = {
			version: 1,
			switches: Object.fromEntries([...switches.entries()].sort(([a], [b]) => a.localeCompare(b)))
		};
		const tmp = `${this.file}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify(json, null, 2) + '\n', { mode: 0o600 });
		fs.renameSync(tmp, this.file);
	}
}
