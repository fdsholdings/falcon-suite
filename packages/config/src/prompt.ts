import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildAppendContext } from './loop/append-context.js';
import { buildSystemPrompt, type SystemPromptInput } from './loop/system-prompt.js';
import { DEFAULT_MAX_FILE_CHARS, renderWorkspaceFile } from './loop/workspace.js';
import { DEFAULT_MEMORY_SETTINGS, type MemorySettings } from './store.js';

/** The subset of the OpenClaw before_prompt_build ctx this plugin reads. */
export type HookContext = {
	agentId?: string;
	sessionKey?: string;
	workspaceDir?: string;
	memoryAudience?: { kind?: string };
	sandboxed?: boolean;
	readOnly?: boolean;
	chatType?: string;
	trigger?: string;
	jobId?: string;
	agentHarnessId?: string;
};

export type RenderOptions = {
	maxFileChars?: number;
	now?: Date | string | number;
	timeZone?: string;
	host?: string;
	memory?: MemorySettings;
};

const PATH_GUIDANCE =
	'Relative paths resolve from the working directory. Use absolute paths for files outside it.';

function readText(file: string): string | undefined {
	try {
		return fs.readFileSync(file, 'utf8');
	} catch {
		return undefined;
	}
}

function workspaceFile(
	workspaceDir: string | undefined,
	name: string,
	limit: number
): string | undefined {
	if (!workspaceDir) return undefined;
	const content = readText(path.join(workspaceDir, name));
	if (content === undefined || content.length === 0) return undefined;
	return renderWorkspaceFile({ name, content }, limit);
}

export type MemoryClass = 'private' | 'shared' | 'background' | 'unknown';

/** Classifies the turn for the three memory switches. Unknown input omits memory. */
export function memoryClass(ctx: HookContext): MemoryClass {
	const key = (ctx.sessionKey ?? '').toLowerCase();
	const chatType = ctx.chatType?.toLowerCase();
	if (chatType) return chatType === 'direct' ? 'private' : 'shared';
	// A shared destination wins over a trigger: a cron turn into a group is
	// still a group turn.
	if (/:(group|channel|room|guild)(:|[-_])/.test(key) || /@g\.us/.test(key)) return 'shared';
	if (/:(subagent|subagents|cron|heartbeat|acp|isolated):/.test(key)) return 'background';
	if (ctx.jobId || (ctx.trigger && ctx.trigger !== 'user')) return 'background';
	if (key.endsWith(':main')) {
		// A main key can be a group routed with groupScope=main.
		if (ctx.memoryAudience?.kind === 'conversation') return 'unknown';
		return 'private';
	}
	if (key.includes(':direct:') || key.includes(':dm:')) return 'private';
	const kind = ctx.memoryAudience?.kind;
	if (kind === 'owner-private') return 'private';
	if (kind === 'conversation') return 'unknown';
	if (!key) return 'unknown';
	return 'private';
}

function memoryEligible(ctx: HookContext, memory: MemorySettings): boolean {
	const cls = memoryClass(ctx);
	return cls === 'unknown' ? false : memory[cls];
}

function osLabel(): string {
	return `${os.type()} ${os.release()} (${os.arch()})`;
}

/** Turns the hook ctx and workspace files into pure Agent Loop inputs. */
export function promptInputFromContext(
	ctx: HookContext,
	options?: { maxFileChars?: number; host?: string; memory?: MemorySettings }
): SystemPromptInput {
	const rawLimit = options?.maxFileChars;
	const limit =
		typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit > 0
			? Math.floor(rawLimit)
			: DEFAULT_MAX_FILE_CHARS;
	const memory = options?.memory ?? DEFAULT_MEMORY_SETTINGS;
	const dir = ctx.workspaceDir;
	return {
		workspaceFiles: {
			agentsMd: workspaceFile(dir, 'AGENTS.md', limit),
			soulMd: workspaceFile(dir, 'SOUL.md', limit),
			identityMd: workspaceFile(dir, 'IDENTITY.md', limit),
			workspacePreferences: workspaceFile(dir, 'USER.md', limit),
			// The ordinary hook does not carry the selected profile id, so the
			// personal file is omitted rather than guessed from users/.
			personalInstructions: undefined,
			memoryMd: memoryEligible(ctx, memory) ? workspaceFile(dir, 'MEMORY.md', limit) : undefined
		},
		workspaceFacts: {
			workingDirectory: dir,
			pathGuidance: PATH_GUIDANCE
		},
		runtimeFacts: {
			agentId: ctx.agentId,
			sessionKey: ctx.sessionKey,
			host: options?.host ?? os.hostname(),
			os: osLabel()
		}
	};
}

export type RenderedPrompt = {
	systemPrompt: string;
	appendContext: string;
};

/** Renders the Fredbot v1 system prompt and per-turn current-time block. */
export function renderPromptForContext(
	ctx: HookContext,
	options: RenderOptions = {}
): RenderedPrompt {
	const input = promptInputFromContext(ctx, {
		maxFileChars: options.maxFileChars,
		host: options.host,
		memory: options.memory
	});
	const timeZone = options.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
	return {
		systemPrompt: buildSystemPrompt(input),
		appendContext: buildAppendContext({
			currentTime: {
				now: options.now ?? new Date(),
				timeZone
			}
		})
	};
}
