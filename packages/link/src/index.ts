import { getToolPluginMetadata, toolPluginMetadataSymbol } from 'openclaw/plugin-sdk/tool-plugin';
import { toolsDirectory } from './state.js';
import {
	defineFeaturePlugin,
	type FeatureInvocationContext
} from 'openclaw/plugin-sdk/feature-plugin';
import { getPluginRuntimeGatewayRequestScope } from 'openclaw/plugin-sdk/plugin-runtime';
import path from 'node:path';
import { accountBrief } from './brief.js';
import { contract, legacyTools } from './contract.js';
import { overview } from './status.js';
import { LinkService } from './service.js';
import { LEGACY_ID, PLUGIN_ID } from './identity.js';
import { PROVIDERS } from './providers/index.js';
import { BASE_SCOPES } from './providers/ui.js';

// Account facts are omitted in group, channel and room conversations and provided elsewhere.
const shared = (sessionKey: string) =>
	/^agent:[^:]+:[^:]+:(?:group|channel|room):/.test(sessionKey);
function person(context: FeatureInvocationContext): string {
	if (context.source !== 'session-action')
		throw new Error('This operation requires the signed-in Fredbot Tools page.');
	const client = (getPluginRuntimeGatewayRequestScope()?.client ?? context.action.client) as any;
	if (!client || client.invalidated || client.internal?.syntheticClient)
		throw new Error('A signed-in operator is required.');
	return (
		client.authenticatedUserProfile?.profileId ??
		client.internal?.operatorRoleActor?.profileId ??
		'gateway-owner'
	);
}
const feature = defineFeaturePlugin({
	contract,
	name: 'Fredbot Tools',
	description: 'Connect and maintain known integrations.',
	setup(api) {
		let link: LinkService | undefined;
		const ready = () => {
			if (!link) throw new Error('Fredbot Tools is starting. Try again shortly.');
			return link;
		};
		api.registerService({
			id: PLUGIN_ID,
			start(ctx) {
				if (link) return;
				link = new LinkService(toolsDirectory(ctx.stateDir));
				link.resume();
			},
			stop() {
				link?.stop();
				link = undefined;
			}
		});
		// Account facts for human and agent accounts, without credential values.
		api.on('before_prompt_build', async (_event, ctx) => {
			try {
				if (!link || !ctx.agentId || !ctx.sessionKey || shared(ctx.sessionKey)) return;
				await link.discover();
				return { prependContext: accountBrief(link.accounts(), link.discoveryUnavailable) };
			} catch {
				return;
			}
		});
		return {
			async status() {
				const l = ready();
				const [status, ...catalogs] = await Promise.all([
					overview(l.dir),
					...PROVIDERS.map((p) => (p.catalog ? l.catalog(p.ui.id).catch(() => null) : null))
				]);
				return {
					...status,
					catalogs: Object.fromEntries(PROVIDERS.map((p, i) => [p.ui.id, catalogs[i]])),
					baseline_scopes: BASE_SCOPES
				};
			},
			async accounts(input, context) {
				const l = ready();
				if (
					context.source === 'tool' &&
					(!context.tool.sessionKey || shared(context.tool.sessionKey))
				)
					throw new Error('Account facts are not available in this conversation.');
				await l.discover();
				return input.account_id ? l.invocation(input.account_id) : { accounts: l.report() };
			},
			viewer(_input, context) {
				return { profile_id: person(context) };
			},
			start(input, context) {
				return ready().start(input, person(context));
			},
			login(input, context) {
				return ready().poll(input.id, person(context));
			},
			pair_browser(input, context) {
				return ready().pairBrowser(input.id, person(context), input.action);
			},
			finish(input, context) {
				return ready().finish(input.id, input.redirect, person(context));
			},
			connect_key(input, context) {
				person(context);
				return ready().connectKey(input);
			},
			cancel(input, context) {
				return ready().cancel(input.id, person(context));
			},
			check(input, context) {
				person(context);
				return ready().check(input.account_id);
			},
			remove(input, context) {
				person(context);
				return ready().remove(input.account_id);
			},
			metadata(input, context) {
				person(context);
				return ready().metadata(input.account_id, input.owner, input.purpose);
			},
			skills(input, context) {
				person(context);
				return ready().skills(input.provider, input.action);
			},
			install(input, context) {
				person(context);
				return ready().install(input.provider, input.replace === true);
			}
		};
	}
});

// Declare the aliases for static policy checks, but expose them only for a legacy store.
// Reuse the SDK's factory (validation, caller context, admission, cancellation and call ID).
// The oldest supported SDK has no isToolAvailable; null is supported by both generations.
const metadata = getToolPluginMetadata(feature)!;
metadata.configSchema = {
	type: 'object',
	additionalProperties: false,
	properties: {
		legacyTools: {
			type: 'boolean',
			description:
				'Enable previous tool names during the compatibility release. Defaults to existing legacy stores only.'
		}
	}
};

for (const tool of [...metadata.tools]) {
	const name = legacyTools[tool.name];
	if (name) metadata.tools.push({ ...tool, name });
}
const plugin: typeof feature = {
	...feature,
	configSchema: { jsonSchema: metadata.configSchema },
	register(api) {
		let stateDir: string | undefined;
		const registerService: typeof api.registerService = (service) => {
			if (service.id !== PLUGIN_ID) return api.registerService(service);
			api.registerService({
				...service,
				start(ctx) {
					stateDir = ctx.stateDir;
					return service.start(ctx);
				}
			});
		};
		const registerTool: typeof api.registerTool = (factory, options) => {
			api.registerTool(factory, options);
			const name = options?.name && legacyTools[options.name];
			if (!name || typeof factory !== 'function') return;
			api.registerTool(
				(context) => {
					const root =
						stateDir ?? api.runtime?.state?.resolveStateDir?.() ?? process.env.OPENCLAW_STATE_DIR;
					const upgraded = root && path.basename(toolsDirectory(root)) === LEGACY_ID;
					if (!(api.pluginConfig?.legacyTools ?? upgraded)) return null;
					const tool = factory(context);
					return tool && !Array.isArray(tool) ? { ...tool, name } : null;
				},
				{ ...options, name }
			);
		};
		return feature.register(
			Object.create(api, {
				registerService: { value: registerService },
				registerTool: { value: registerTool }
			})
		);
	}
};
Object.defineProperty(plugin, toolPluginMetadataSymbol, { value: metadata });
export default plugin;
