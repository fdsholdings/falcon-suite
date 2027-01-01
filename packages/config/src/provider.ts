import {
	buildActiveMemoryPromptSection,
	getMemoryCapabilityRegistration
} from 'openclaw/plugin-sdk/memory-host-core';
import type { FeatureInvocationContext } from 'openclaw/plugin-sdk/feature-plugin';

type Client = NonNullable<
	Extract<FeatureInvocationContext, { source: 'session-action' }>['action']['client']
>;
type Config = FeatureInvocationContext['api']['config'];
type Registration = ReturnType<typeof getMemoryCapabilityRegistration>;

function activeProvider(): Registration {
	try {
		return getMemoryCapabilityRegistration();
	} catch {
		return undefined;
	}
}

/** Keep the provider's own instructions, with the host's finalized tool set.
 * Never run a provider prompt builder to populate an editor preview. */
export function providerGuidance(
	ctx: {
		agentId?: string;
		sessionKey?: string;
		sandboxed?: boolean;
		activeProjectKeys?: readonly string[];
	},
	tools: readonly string[],
	config: Config
): string {
	try {
		return buildActiveMemoryPromptSection({
			availableTools: new Set(tools),
			agentId: ctx.agentId,
			agentSessionKey: ctx.sessionKey,
			sandboxed: ctx.sandboxed,
			projectKey: ctx.activeProjectKeys?.[0],
			citationsMode: config.memory?.citations
		}).join('\n');
	} catch {
		// Older hosts and isolated registration contexts may lack a registry.
		return '';
	}
}

export type ProviderReport = {
	provider: string | null;
	status: 'unknown' | 'incomplete' | 'degraded' | 'unavailable' | 'disabled';
	checkedAt: string | null;
};

/** A provider's "ready" answers availability only, not successful learning or recall.
 * Do not send probes, open a session as its owner, or forward diagnostic details. */
export async function providerReport(
	config: Config,
	agentId: string,
	client: Client | undefined,
	registration = activeProvider()
): Promise<ProviderReport> {
	const slot = config.plugins?.slots?.memory?.trim();
	// The pinned SDK returns the resolved registration without a selection
	// flag. Explicit mismatches must never open a different provider.
	const selected = registration?.memorySlotSelected === false ? undefined : registration;
	const provider = slot || selected?.pluginId || null;
	const unknown: ProviderReport = { provider, status: 'unknown', checkedAt: null };
	if (slot === 'none') return { ...unknown, status: 'disabled' };
	const runtime = selected?.capability.providerRuntime;
	if (!provider || provider !== selected?.pluginId || !runtime || !client?.assertCurrent)
		return unknown;
	const signal = AbortSignal.timeout(3000);
	const assertCurrent = () => {
		signal.throwIfAborted();
		client.assertCurrent?.();
	};
	const check = async (): Promise<ProviderReport> => {
		assertCurrent();
		const opened = await runtime.open({
			agentId,
			cfg: config,
			purpose: 'status',
			context: {
				authority: { kind: 'operator', scopes: client.scopes, connId: client.connId },
				assertCurrent,
				signal
			}
		});
		if (!opened.provider) return unknown;
		try {
			assertCurrent();
			const { status } = await opened.provider.health();
			assertCurrent();
			if (status !== 'ready' && status !== 'degraded' && status !== 'unavailable') return unknown;
			return {
				provider,
				status: status === 'ready' ? 'incomplete' : status,
				checkedAt: new Date().toISOString()
			};
		} finally {
			await opened.provider.close();
		}
	};
	try {
		return await Promise.race([
			check(),
			new Promise<ProviderReport>((resolve) =>
				signal.addEventListener('abort', () => resolve(unknown), { once: true })
			)
		]);
	} catch {
		return unknown;
	}
}
