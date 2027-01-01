import fs from 'node:fs';
import path from 'node:path';
import { emptyBehavior, isBehavior, type Behavior, type BehaviorState } from './behavior.js';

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
	behavior?: BehaviorState;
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
	private writable = true;
	private extra: Record<string, unknown> = {};

	constructor(private readonly dir: string) {
		this.file = path.join(dir, 'switches.json');
		this.load();
	}

	private load(): void {
		try {
			const raw = fs.readFileSync(this.file, 'utf8');
			const parsed = JSON.parse(raw) as SettingsFile;
			const next = new Map<string, StoredAgent>();
			if (
				parsed?.version === 2 &&
				parsed.agents &&
				typeof parsed.agents === 'object' &&
				!Array.isArray(parsed.agents) &&
				!parsed.switches
			) {
				const { agents, version, ...extra } = parsed;
				this.extra = extra;
				for (const [id, rawAgent] of Object.entries(agents)) {
					if (!id || !rawAgent || typeof rawAgent !== 'object' || Array.isArray(rawAgent))
						throw new Error('Invalid agent settings.');
					const agent = rawAgent as Record<string, unknown>;
					if (agent.enabled !== undefined && typeof agent.enabled !== 'boolean')
						throw new Error('Invalid switch.');
					if (
						agent.memory !== undefined &&
						(!agent.memory ||
							typeof agent.memory !== 'object' ||
							Array.isArray(agent.memory) ||
							Object.entries(agent.memory).some(
								([key, value]) =>
									Object.hasOwn(DEFAULT_MEMORY_SETTINGS, key) && typeof value !== 'boolean'
							))
					)
						throw new Error('Invalid memory settings.');
					const behavior = agent.behavior as BehaviorState | undefined;
					if (
						behavior !== undefined &&
						(!behavior ||
							Object.keys(behavior).some(
								(key) => !['revision', 'current', 'previous'].includes(key)
							) ||
							!Number.isSafeInteger(behavior.revision) ||
							behavior.revision < 1 ||
							!isBehavior(behavior.current) ||
							(behavior.previous !== undefined && !isBehavior(behavior.previous)))
					) {
						throw new Error('Unrecognized behavior settings.');
					}
					const prior = contextInjectionFrom(agent.contextInjectionPrior);
					if (prior !== agent.contextInjectionPrior)
						throw new Error('Invalid context injection settings.');
					next.set(id, {
						...agent,
						enabled: agent.enabled === true,
						memory: memoryFrom(agent.memory)
					});
				}
				this.agents = next;
				return;
			}
			const entries = parsed?.switches;
			if (
				(parsed?.version !== 1 && parsed?.version !== undefined) ||
				parsed?.agents ||
				!entries ||
				typeof entries !== 'object' ||
				Array.isArray(entries)
			)
				throw new Error('Unsupported settings.');
			const { switches, version, ...extra } = parsed;
			this.extra = extra;
			for (const [id, value] of Object.entries(entries)) {
				if (!id || typeof value !== 'boolean') throw new Error('Invalid legacy settings.');
				if (value) next.set(id, { enabled: true, memory: { ...DEFAULT_MEMORY_SETTINGS } });
			}
			this.agents = next;
		} catch (error) {
			// Stay off but never overwrite an unreadable or incompatible version.
			this.writable = (error as NodeJS.ErrnoException).code === 'ENOENT';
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

	getBehavior(agentId: string): BehaviorState {
		return structuredClone(
			this.agents.get(agentId)?.behavior ?? { revision: 0, current: emptyBehavior }
		);
	}

	saveBehavior(agentId: string, revision: number, current: Behavior): BehaviorState {
		const prior = this.getBehavior(agentId);
		if (revision !== prior.revision)
			throw new Error('Settings changed. Reopen the editor and preview again.');
		if (!isBehavior(current)) throw new Error('Invalid agent behavior.');
		const behavior = { revision: revision + 1, current: { ...current }, previous: prior.current };
		this.update(agentId, { behavior });
		return this.getBehavior(agentId);
	}

	private update(agentId: string, patch: Partial<StoredAgent>): void {
		const next = new Map(this.agents);
		next.set(agentId, { ...(next.get(agentId) ?? this.getSettings(agentId)), ...patch });
		this.save(next);
		this.agents = next;
	}

	set(agentId: string, enabled: boolean): void {
		this.update(agentId, { enabled });
	}

	setMemory(agentId: string, patch: Partial<MemorySettings>): AgentSettings {
		const { enabled, memory } = this.getSettings(agentId);
		if (typeof patch.private === 'boolean') memory.private = patch.private;
		if (typeof patch.shared === 'boolean') memory.shared = patch.shared;
		if (typeof patch.background === 'boolean') memory.background = patch.background;
		this.update(agentId, { memory });
		return { enabled, memory };
	}

	assertWritable(): void {
		if (!this.writable)
			throw new Error(
				'Settings could not be read safely. Restore a compatible switches.json before saving.'
			);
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
		this.assertWritable();
		fs.mkdirSync(this.dir, { recursive: true });
		const json: SettingsFile = {
			...this.extra,
			version: 2,
			agents: Object.fromEntries([...agents.entries()].sort(([a], [b]) => a.localeCompare(b)))
		};
		const tmp = `${this.file}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify(json, null, 2) + '\n', { mode: 0o600 });
		fs.renameSync(tmp, this.file);
	}
}
