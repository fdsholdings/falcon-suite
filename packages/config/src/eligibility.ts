/** Shared turn eligibility for both Fredbot prompt hooks. */
export type EligibilityContext = {
	agentHarnessId?: unknown;
	executionPath?: unknown;
};

/**
 * Decides whether a turn may use Fredbot's embedded prompt and turn context.
 * A host-provided executionPath must be exactly 'embedded'; an explicit harness
 * must be 'openclaw'. Missing fields stay eligible for backward compatibility
 * with hosts that omit them on embedded turns.
 */
export function isFredbotEligibleTurn(ctx: EligibilityContext): boolean {
	if (ctx.executionPath !== undefined) {
		if (typeof ctx.executionPath !== 'string') return false;
		if (ctx.executionPath.trim() !== 'embedded') return false;
	}
	if (ctx.agentHarnessId !== undefined) {
		if (typeof ctx.agentHarnessId !== 'string') return false;
		if (ctx.agentHarnessId && ctx.agentHarnessId !== 'openclaw') return false;
	}
	return true;
}
