import path from 'node:path';
import { getToolPluginMetadata, toolPluginMetadataSymbol } from 'openclaw/plugin-sdk/tool-plugin';
import { vaultDirectory } from './store/directory.js';
import {
	defineFeaturePlugin,
	type FeatureInvocationContext
} from 'openclaw/plugin-sdk/feature-plugin';
import { getRuntimeConfigSourceSnapshot } from 'openclaw/plugin-sdk/runtime-config-snapshot';
import { contract, legacyTools } from './contract.js';
import { LEGACY_ID, PLUGIN_ID } from './identity.js';
import { currentHuman } from './plugin/identity.js';
import { secureResolverPath } from './plugin/install.js';
import { currentVault, lastFailure, startVault } from './plugin/runtime.js';
import type { Request } from './store/audit.js';
import type { Actor, EntryFields, VaultOps } from './store/ops.js';
import { DEFAULT_PROVIDER_ALIAS } from './store/paths.js';
import { vaultProviders } from './store/usages.js';

/** Who is calling: the agent behind a tool call, or the signed-in person behind the Control UI. */
function actorFor(context: FeatureInvocationContext): Actor {
	if (context.source === 'tool') {
		const agentId = context.tool.agentId;
		if (!agentId) throw new Error('Fredbot Vault needs the calling agent');
		return `agent:${agentId}`;
	}
	const human = currentHuman();
	if (human) return human.id;
	// As in Work: the Gateway admits only operator connections with the operation's scope to a
	// plugin session action, so a caller that reached here is a signed-in operator even when the
	// request scope does not expose the connection. Vault is shared per Gateway (spec §1).
	if (context.source === 'session-action') {
		const scopes = context.action.client?.scopes ?? [];
		if (scopes.some((s) => s.startsWith('operator.'))) return 'person:gateway-owner';
	}
	throw new Error('Fredbot Vault needs a signed-in person');
}

/** A retried tool call carries the same id, so its key makes the retry a no-op (spec §10). */
const keyFor = (context: FeatureInvocationContext, given?: string) =>
	given ?? (context.source === 'tool' ? `tool:${context.toolCallId}` : undefined);

const invalid = (reason: string) => ({
	outcome: 'rejected' as const,
	code: 'invalid_input',
	reason
});

/** Turn a Rejection thrown by a read into the tool's answer; anything else propagates. */
async function answer<T>(run: () => Promise<T>) {
	try {
		return await run();
	} catch (error) {
		const code = (error as { code?: string }).code;
		if (code === 'not_found' || code === 'ambiguous' || code === 'invalid_input')
			return { outcome: 'rejected' as const, code, reason: (error as Error).message };
		throw error;
	}
}

const feature = defineFeaturePlugin({
	contract,
	name: 'Fredbot Vault',
	description: 'Credentials for your agents and OpenClaw, stored in your KeePassXC database.',
	setup(api, events) {
		// The plugin's own directory, read while registering (the API does not answer it later).
		let root: string | undefined;
		try {
			root = api.resolvePath?.('.');
		} catch {
			root = undefined;
		}
		api.registerService({
			id: PLUGIN_ID,
			async start(ctx) {
				try {
					const fixed = secureResolverPath(root);
					if (fixed.length)
						api.logger?.info?.(
							`Fredbot Vault removed group/world write from ${fixed.join(', ')} so OpenClaw can run its resolver; run \`openclaw secrets reload\` if Vault references failed at startup`
						);
				} catch (error) {
					api.logger?.warn?.(
						`Fredbot Vault could not check its resolver path: ${(error as Error).message}`
					);
				}
				// Storage locations are not configurable (spec §3).
				try {
					await startVault(ctx.stateDir);
					ctx.serviceHealth?.clearFailure();
				} catch (error) {
					// The Vault tab says why; the Gateway's service health carries the same reason.
					ctx.serviceHealth?.reportFailure(error);
					api.logger?.warn?.(`Fredbot Vault unavailable: ${(error as Error).message}`);
				}
			}
			// No stop: the Vault is shared with the registration that replaces this one.
		});

		/**
		 * OpenClaw's live config, for Usages (spec §5). `api.runtime.config.current()` is the runtime
		 * snapshot, in which resolved credentials stand where the SecretRefs were (checked on
		 * OpenClaw 2026.9.7), so Usages read the source snapshot that goes with it: the same live
		 * config, as written, with its SecretRefs. Neither is stored.
		 */
		const liveConfig = (): unknown => {
			try {
				return getRuntimeConfigSourceSnapshot() ?? api.runtime.config.current();
			} catch {
				return {};
			}
		};

		const changed = () => {
			try {
				events.emit('changed', { at: new Date().toISOString() });
			} catch (error) {
				api.logger?.warn?.(`Fredbot Vault change notice failed: ${(error as Error).message}`);
			}
		};
		const committed = <T extends { outcome: string }>(r: T) => {
			if (r.outcome === 'committed') changed();
			return r;
		};

		/** Tell the agent that asked (spec §9): the entry is ready, never its value. */
		const tell = (request: Request | null, text: string) => {
			if (!request?.session || !request.actor.startsWith('agent:')) return;
			const agentId = request.actor.slice('agent:'.length);
			try {
				const queued = api.runtime.system.enqueueSystemEvent(text, {
					sessionKey: request.session,
					agentId
				});
				if (!queued)
					api.logger?.warn?.(`Fredbot Vault could not tell ${request.actor}: not queued`);
			} catch (error) {
				api.logger?.warn?.(
					`Fredbot Vault could not tell ${request.actor}: ${(error as Error).message}`
				);
			}
		};

		const providerAlias = () =>
			vaultProviders(liveConfig(), PLUGIN_ID)[0] ?? DEFAULT_PROVIDER_ALIAS;

		return {
			async agent(input, context) {
				const ops = await currentVault();
				const actor = actorFor(context);
				const i = input;
				const fields: EntryFields = {
					title: i.title,
					group: i.group,
					username: i.username,
					url: i.url,
					notes: i.notes
				};
				switch (i.action) {
					case 'list':
						return answer(() => ops.agentList({ group: i.group, search: i.search }));
					case 'get':
						if (!i.path) return invalid('get: give the entry path');
						return answer(() => ops.agentEntry(i.path!, liveConfig(), PLUGIN_ID));
					case 'retrieve':
						return ops.retrieve(
							actor,
							{ path: i.path ?? '', uuid: i.uuid },
							i.field ?? 'Password',
							{
								session: context.source === 'tool' ? (context.tool.sessionKey ?? null) : null
							}
						);
					case 'store': {
						if (!i.title) return invalid('store: give a title');
						if (!i.password)
							return invalid('store: give the password (to ask the person instead, use request)');
						if (i.reason) return invalid('store: reason is for request');
						// The result names the path and Reference; the value is never echoed.
						const r = await ops.create(
							actor,
							{ ...fields, password: i.password },
							{
								key: keyFor(context),
								action: 'store'
							}
						);
						return committed(r);
					}
					case 'update': {
						if (!i.path) return invalid('update: give the entry path');
						if (i.reason) return invalid('update: reason is for request');
						const given = { ...fields, password: i.password };
						if (Object.values(given).every((v) => v === undefined))
							return invalid('update: give at least one field to change');
						// The result names the path, the changed field names and the Reference; never a value.
						return committed(
							await ops.update(actor, { path: i.path, uuid: i.uuid }, given, keyFor(context), {
								live: true
							})
						);
					}
					case 'recycle':
						if (!i.path) return invalid('recycle: give the entry path');
						// Reversible: a person restores it from the Recycle Bin; only a person deletes forever.
						return committed(
							await ops.recycle(actor, { path: i.path, uuid: i.uuid }, keyFor(context))
						);
					case 'withdraw': {
						if (!i.path) return invalid('withdraw: give the path of the Request');
						const { result, request } = await ops.withdraw(
							actor,
							{ path: i.path, uuid: i.uuid },
							keyFor(context)
						);
						// Another agent's Request: tell the agent that asked, never silently.
						if (result.outcome === 'committed' && request && request.actor !== actor)
							tell(
								request,
								`Fredbot Vault: your request for ${i.path} was withdrawn by ${actor}; it will not be filled.`
							);
						return committed(result);
					}
					case 'request': {
						if (!i.title) return invalid('request: give a title');
						if (i.password)
							return invalid('request: leave out the password; use store if you hold it');
						if (!i.reason) return invalid('request: say in one line why you need it (reason)');
						const session = context.source === 'tool' ? (context.tool.sessionKey ?? null) : null;
						const r = await ops.request(
							actor,
							{ ...fields, reason: i.reason, session },
							keyFor(context)
						);
						return committed(
							r.outcome === 'committed'
								? {
										...r,
										note: 'It waits under Needs a value in the Vault tab. You will be told here when it is filled.'
									}
								: r
						);
					}
				}
				return invalid('Unknown action');
			},

			async browse(input) {
				let ops: VaultOps;
				try {
					ops = await currentVault();
				} catch (error) {
					// Never an empty list: the tab shows why (spec §3).
					return {
						unavailable: (error as Error).message ?? lastFailure() ?? 'Fredbot Vault is unavailable'
					};
				}
				switch (input.view) {
					case 'overview':
						return { ...(await ops.overview()), provider_alias: providerAlias() };
					case 'list':
						return answer(async () => ({
							entries: await ops.list({
								group: input.group,
								scope: input.scope,
								search: input.search
							})
						}));
					case 'entry':
						if (!input.path) return invalid('entry: give the path');
						return answer(() => ops.entry(input.path!, input.uuid, liveConfig(), PLUGIN_ID));
					case 'history':
						return {
							events: ops.history({
								path: input.path,
								entry: input.entry,
								match: input.match,
								under: input.under,
								actor: input.actor,
								action: input.action,
								before: input.before,
								limit: input.limit
							})
						};
				}
				return invalid('Unknown view');
			},

			async reveal(input, context) {
				const ops = await currentVault();
				return ops.reveal(
					actorFor(context),
					{ path: input.path, uuid: input.uuid },
					input.field,
					input.purpose,
					input.version
				);
			},

			async edit(input, context) {
				const ops = await currentVault();
				const actor = actorFor(context);
				const key = input.idempotency_key;
				const at = { path: input.path ?? '', uuid: input.uuid };
				const f = input.fields ?? {};
				const needPath = () => (input.path ? null : invalid(`${input.command}: give the path`));
				switch (input.command) {
					case 'create_entry':
						return committed(await ops.create(actor, f, { key }));
					case 'update_entry':
						return needPath() ?? committed(await ops.update(actor, at, f, key));
					case 'recycle_entry':
						return needPath() ?? committed(await ops.recycle(actor, at, key));
					case 'restore_version':
						if (input.version === undefined) return invalid('restore_version: give the version');
						return needPath() ?? committed(await ops.restoreVersion(actor, at, input.version, key));
					case 'delete_forever':
						return needPath() ?? committed(await ops.deleteForever(actor, at, key));
					case 'fill_request': {
						if (needPath()) return needPath();
						const { result, request } = await ops.fill(actor, at, f.password ?? '', key);
						if (result.outcome === 'committed')
							tell(
								request,
								`Fredbot Vault: the entry you requested, ${result.path}, now has a value.${result.reference ? ` Retrieve it with fredbot_vault action retrieve, or use its config reference "${result.reference}".` : ''}`
							);
						return committed(result);
					}
					case 'dismiss_request': {
						if (needPath()) return needPath();
						const { result, request } = await ops.dismiss(actor, at, key);
						if (result.outcome === 'committed')
							tell(
								request,
								`Fredbot Vault: your request for ${at.path} was dismissed; it will not be filled.`
							);
						return committed(result);
					}
					case 'create_group':
						if (!input.name) return invalid('create_group: give a name');
						return committed(await ops.createGroup(actor, input.parent ?? '', input.name, key));
					case 'rename_group':
						if (!input.name) return invalid('rename_group: give a name');
						return needPath() ?? committed(await ops.renameGroup(actor, at.path, input.name, key));
					case 'move_group':
						return (
							needPath() ?? committed(await ops.moveGroup(actor, at.path, input.parent ?? '', key))
						);
					case 'delete_group':
						return needPath() ?? committed(await ops.deleteGroup(actor, at.path, key));
				}
				return invalid('Unknown command');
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
					const upgraded = root && path.basename(vaultDirectory(root)) === LEGACY_ID;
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
