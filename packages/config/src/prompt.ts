import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPrependContext } from './loop/prepend.js';
import { buildSystemPrompt, type SystemPromptInput } from './loop/system-prompt.js';
import { DEFAULT_MAX_FILE_CHARS, renderWorkspaceFile } from './loop/workspace.js';

/** The subset of the OpenClaw before_prompt_build ctx this plugin reads. */
export type HookContext = {
	agentId?: string;
	sessionKey?: string;
	workspaceDir?: string;
	memoryAudience?: { kind?: string };
	sandboxed?: boolean;
};

export type RenderOptions = {
	maxFileChars?: number;
	now?: Date | string | number;
	timeZone?: string;
	host?: string;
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

function memoryEligible(ctx: HookContext): boolean {
	const key = ctx.sessionKey ?? '';
	if (!key) return false;
	if (/:(group|channel|room):/.test(key)) return false;
	if (/:(subagent|subagents|cron|acp|isolated):/.test(key)) return false;
	const kind = ctx.memoryAudience?.kind;
	if (kind === 'owner-private' || kind === 'conversation') return true;
	// CLI and direct sessions may omit memoryAudience; their private session
	// keys still match OpenClaw's stock workspace-file eligibility.
	return kind === undefined;
}

function osLabel(): string {
	return `${os.type()} ${os.release()} (${os.arch()})`;
}

/** Turns the hook ctx and workspace files into pure Agent Loop inputs. */
export function promptInputFromContext(
	ctx: HookContext,
	options?: { maxFileChars?: number; host?: string }
): SystemPromptInput {
	const rawLimit = options?.maxFileChars;
	const limit =
		typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit > 0
			? Math.floor(rawLimit)
			: DEFAULT_MAX_FILE_CHARS;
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
			memoryMd: memoryEligible(ctx) ? workspaceFile(dir, 'MEMORY.md', limit) : undefined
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
	prependContext: string;
};

/** Renders the Fredbot v1 system prompt and current-time block for one turn. */
export function renderPromptForContext(
	ctx: HookContext,
	options: RenderOptions = {}
): RenderedPrompt {
	const input = promptInputFromContext(ctx, {
		maxFileChars: options.maxFileChars,
		host: options.host
	});
	const timeZone = options.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
	return {
		systemPrompt: buildSystemPrompt(input),
		prependContext: buildPrependContext({
			now: options.now ?? new Date(),
			timeZone
		})
	};
}
