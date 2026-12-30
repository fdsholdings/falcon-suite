import fs from 'node:fs';
import path from 'node:path';

export type MemorySettings = {
	private: boolean;
	shared: boolean;
	background: boolean;
};

export type AgentSettings = {
	enabled: boolean;
	memory: MemorySettings;
};

export const DEFAULT_MEMORY_SETTINGS: MemorySettings = {
	private: true,
	shared: false,
	background: true
};

type StoredAgent = AgentSettings & {
	contextInjectionPrior?: string | null;
};

type SettingsFile = {
	version?: number;
	agents?: Record<string, unknown>;
	// Version 1 legacy shape.
	switches?: Record<string, unknown>;
};

function memoryFrom(value: unknown): MemorySettings {
	const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
	return {
		private: typeof raw.private === 'boolean' ? raw.private : DEFAULT_MEMORY_SETTINGS.private,
		shared: typeof raw.shared === 'boolean' ? raw.shared : DEFAULT_MEMORY_SETTINGS.shared,
		background:
			typeof raw.background === 'boolean' ? raw.background : DEFAULT_MEMORY_SETTINGS.background
	};
}

function contextInjectionFrom(value: unknown): string | null | undefined {
	if (value === null) return null;
	if (value === undefined) return undefined;
	if (typeof value === 'string') return value;
	return undefined;
}

/**
 * Per-agent Fredbot Config settings. Every agent is off until switched on, and
 * its memory choices default to private on, shared off, background on. State
 * lives in the plugin's own state directory; memory choices survive switching
 * an agent off.
 */
export class SwitchStore {
	readonly file: string;
	private agents = new Map<string, StoredAgent>();

	constructor(private readonly dir: string) {
		this.file = path.join(dir, 'switches.json');
		this.load();
	}

	private load(): void {
		try {
			const raw = fs.readFileSync(this.file, 'utf8');
			const parsed = JSON.parse(raw) as SettingsFile;
			const next = new Map<string, StoredAgent>();
			if (parsed?.version === 2 && parsed.agents && typeof parsed.agents === 'object') {
				for (const [id, rawAgent] of Object.entries(parsed.agents)) {
					if (typeof id !== 'string' || id.length === 0) continue;
					const agent =
						rawAgent && typeof rawAgent === 'object' ? (rawAgent as Record<string, unknown>) : {};
					const prior = contextInjectionFrom(agent.contextInjectionPrior);
					next.set(id, {
						enabled: agent.enabled === true,
						memory: memoryFrom(agent.memory),
						...(prior !== undefined ? { contextInjectionPrior: prior } : {})
					});
				}
				this.agents = next;
				return;
			}
			const entries = parsed?.switches;
			if (entries && typeof entries === 'object') {
				for (const [id, value] of Object.entries(entries)) {
					if (typeof id === 'string' && id.length > 0 && value === true)
						next.set(id, { enabled: true, memory: { ...DEFAULT_MEMORY_SETTINGS } });
				}
			}
			this.agents = next;
		} catch {
			// Missing or unreadable file means every agent stays off.
			this.agents = new Map();
		}
	}

	getSettings(agentId: string): AgentSettings {
		const agent = this.agents.get(agentId);
		return {
			enabled: agent?.enabled === true,
			memory: { ...(agent?.memory ?? DEFAULT_MEMORY_SETTINGS) }
		};
	}

	isEnabled(agentId: string): boolean {
		return this.agents.get(agentId)?.enabled === true;
	}

	/** Snapshot of agents switched on; an absent id is off. */
	snapshot(): Record<string, boolean> {
		const out: Record<string, boolean> = {};
		for (const id of [...this.agents.keys()].sort()) {
			if (this.agents.get(id)?.enabled === true) out[id] = true;
		}
		return out;
	}

	/** Snapshot of all enabled agents with their memory settings. */
	settingsSnapshot(): Record<string, AgentSettings> {
		const out: Record<string, AgentSettings> = {};
		for (const id of [...this.agents.keys()].sort()) {
			const agent = this.agents.get(id);
			if (agent?.enabled === true) out[id] = { enabled: true, memory: { ...agent.memory } };
		}
		return out;
	}

	set(agentId: string, enabled: boolean): void {
		const next = new Map(this.agents);
		const prior = next.get(agentId);
		next.set(agentId, {
			enabled,
			memory: { ...(prior?.memory ?? DEFAULT_MEMORY_SETTINGS) },
			...(prior?.contextInjectionPrior !== undefined
				? { contextInjectionPrior: prior.contextInjectionPrior }
				: {})
		});
		this.save(next);
		this.agents = next;
	}

	setMemory(agentId: string, patch: Partial<MemorySettings>): AgentSettings {
		const next = new Map(this.agents);
		const prior = next.get(agentId);
		const memory = { ...(prior?.memory ?? DEFAULT_MEMORY_SETTINGS) };
		if (typeof patch.private === 'boolean') memory.private = patch.private;
		if (typeof patch.shared === 'boolean') memory.shared = patch.shared;
		if (typeof patch.background === 'boolean') memory.background = patch.background;
		const settings: AgentSettings = { enabled: prior?.enabled === true, memory };
		next.set(agentId, {
			...settings,
			...(prior?.contextInjectionPrior !== undefined
				? { contextInjectionPrior: prior.contextInjectionPrior }
				: {})
		});
		this.save(next);
		this.agents = next;
		return settings;
	}

	getContextInjectionPrior(agentId: string): string | null | undefined {
		return this.agents.get(agentId)?.contextInjectionPrior;
	}

	setContextInjectionPrior(agentId: string, prior: string | null | undefined): void {
		const next = new Map(this.agents);
		const current = next.get(agentId) ?? {
			enabled: false,
			memory: { ...DEFAULT_MEMORY_SETTINGS }
		};
		const stored: StoredAgent = { ...current };
		if (prior === undefined) delete stored.contextInjectionPrior;
		else stored.contextInjectionPrior = prior;
		next.set(agentId, stored);
		this.save(next);
		this.agents = next;
	}

	private save(agents: Map<string, StoredAgent>): void {
		fs.mkdirSync(this.dir, { recursive: true });
		const json: SettingsFile = {
			version: 2,
			agents: Object.fromEntries([...agents.entries()].sort(([a], [b]) => a.localeCompare(b)))
		};
		const tmp = `${this.file}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify(json, null, 2) + '\n', { mode: 0o600 });
		fs.renameSync(tmp, this.file);
	}
}
