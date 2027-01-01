# Fredbot Suite release notes and migration

**Compatibility release · review candidate.** The change prepares four separately installable packages. It does not rename a repository, move a registry listing, provision an account or upgrade a running Gateway. Release and deployment require separate approval.

Work is a breaking replacement. It reviews private conversations for missed follow-ups. Config lets you review per-agent settings. Tools replaces the integrations page. Vault keeps its KeePassXC database and supports both generations of provider keys during the transition. There is no automatic transfer of credentials, permissions or data between customers.

## One-release migration map

Package names include the **`@fdsouvenir/`** scope. Each plugin ID below is also the unscoped package name and the key under `plugins.entries`.

| Product        | Previous package → new package                           | Plugin ID and config key         |
| -------------- | -------------------------------------------------------- | -------------------------------- |
| Fredbot Tools  | `@fdsouvenir/falcon-link` → `@fdsouvenir/fredbot-tools`  | `falcon-link` → `fredbot-tools`  |
| Fredbot Vault  | `@fdsouvenir/falcon-vault` → `@fdsouvenir/fredbot-vault` | `falcon-vault` → `fredbot-vault` |
| Fredbot Work   | `@fdsouvenir/falcon-work` → `@fdsouvenir/fredbot-work`   | `falcon-work` → `fredbot-work`   |
| Fredbot Config | `@fdsouvenir/fredbot-config` (unchanged)                 | `fredbot-config` (unchanged)     |

The earlier Agents name was a proposal, not an installed package. The private root workspace is `fredbot-suite`. The Tools release selector is still `link`, not a plugin or registry name. The installer session action remains `install` on the **new** plugin ID. Update saved Tools page links to page ID `tools`. Callback Worker protocol 1, routes, bindings, Office IDs, tokens and CLI provider IDs have not changed. Stripe Link is a separate service.

| Old automation call    | New call                 |
| ---------------------- | ------------------------ |
| `falcon_link_accounts` | `fredbot_tools_accounts` |
| `falcon_link_status`   | `fredbot_tools_status`   |
| `falcon_vault`         | `fredbot_vault`          |

**Work breaks compatibility.** The planner, clerk, jobs, commands and all prior Work tools retire. The only agent operation is `fredbot_work_read`, scoped to a verified private turn. Stop here if an automation depends on old Work. Audit prompts, schedules and tool policies first; replace old calls deliberately. Existing Work policy names can remain as inert denials. Explicitly review the new conversation read access and potential model cost.

For Tools and Vault, manifests declare the legacy plugin IDs and tool contracts for discovery and policy. Fresh installs expose Fredbot tool names only. On upgrades the legacy directory enables aliases, or the migrated entry's `config.legacyTools: true` enables them without a directory. Set it to `false` to rehearse retirement. Old names call the same validated factories, not another plugin, service, hook or database. Apply policy changes to **both** tool names while aliases are enabled. Do not invoke both for the same job.

### Tool access during migration

OpenClaw expands plugin groups by **exact ID**. For example, `tools.allow: ["read", "falcon-*"]` does not grant any Suite tool. The migration renames exact groups such as `falcon-vault` to `fredbot-vault`, but never turns a wildcard into a plugin grant. A tool pattern such as `falcon_work_*` gets explicit counterparts for matching existing tools, not an execution grant. Review exact Work group grants separately: they cover the whole plugin, including private reading.

For `tools.gatewayPolicy`, list each permitted tool in `allow`. For tools with an `action` selector, also specify the allowed actions in `actions` (for example, `"fredbot_vault": ["list", "get"]`). The migration normalizes Suite tool keys such as `FALCON_VAULT` and copies the same limits to both names. If equivalent keys disagree, reconcile them before retrying.

### State and Vault ownership

- Use the existing `<state>/falcon-link/`, `falcon-vault/` and `falcon-work/` directories in place. New installations use `fredbot-tools/`, `fredbot-vault/` and `fredbot-work/`. Never merge trees. Two directories for one component, links instead of directories, retired separate preview stores or unknown schemas require manual reconciliation before startup.
- Retain Tools' whole directory, including account IDs, CLI files, install receipts and `provision.json`. Preserve external CLI homes, paths, callback files, and the original keyring environment. CLI-specific keys win, then `FREDBOT_TOOLS_KEYRING_PASSWORD`, then the existing `FALCON_LINK_KEYRING_PASSWORD`. Do not introduce a different fallback key or re-run provisioning just to rename a plugin.
- Work leaves schemas 100 and 101 untouched. Restore the old version with its snapshot to access that archive. New working context lives in a separate follow-through.db. Older schemas 1/2 must **not** be started as an empty database. Keep unsupported installations on their previous build pending a separate conversion. Never point older code at the upgraded file.
- Vault and the separate resolver share one `vault.lock` and `audit.db` in the selected directory. Keep `<state>/passwords.kdbx` and `<state>/vault.key` together at the root. The executable remains `bin/resolve-secrets.mjs`; there is no separate branded system CLI.
- **A plugin alias is insufficient for SecretRefs.** OpenClaw looks up `secrets.providers.<alias>.pluginIntegration.pluginId` exactly. Change it and `integrationId` from `falcon-vault` to `fredbot-vault` before startup. Both integration IDs are declared for this release, but the owner must be the installed ID. Keep every provider alias (including custom aliases), `secrets.defaults.exec`, and existing path/UUID SecretRefs. The candidate also adds the `fredbot-vault` provider for new references. Do not overwrite an unrelated provider or guess between different configurations.

Example after migration: an existing `{ "source":"exec", "provider":"company", "id":"Services/Example" }` still uses `company`. New references prefer `fredbot-vault`.

```json
{
	"secrets": {
		"providers": {
			"company": {
				"source": "exec",
				"pluginIntegration": { "pluginId": "fredbot-vault", "integrationId": "fredbot-vault" }
			},
			"fredbot-vault": {
				"source": "exec",
				"pluginIntegration": { "pluginId": "fredbot-vault", "integrationId": "fredbot-vault" }
			}
		}
	}
}
```

## Offline upgrade

1. **Inventory and freeze.** Rehearse on a disposable copy with synthetic credentials first. Record the OpenClaw build, channel, versions, installer source, digests, install paths, enabled states, plugin policies, tool restrictions, hooks and provider aliases. Use `openclaw plugins inspect --all --json` privately. Stop the Gateway and workers that write these stores. Pause scheduled work, sign-ins and external edits.
2. **Back up and test restore.** Keep an encrypted, access-controlled, consistent copy of configuration and includes, machine-state plugin index, installed artifacts, external CLI and keyring state, callback provisioning, every data tree, SQLite sidecars, KDBX and key. Preserve permissions and ownership. Never put snapshots or command output in Git, a ticket or a transcript.
3. **Preflight an offline copy** using Node 24.16+. The first command writes no candidate. The second writes a **new** owner-only file, never overwriting the original. It can contain credentials. Supply `--config /absolute/path.json` for a nonstandard config location.

   ```sh
   node scripts/migrate.mjs --state /private/offline-copy
   node scripts/migrate.mjs --state /private/offline-copy --output /private/candidate.json
   ```

   Strict single-file JSON only. Review JSON5, includes, old explicit load paths, specialized policies and malformed state separately; do not flatten or discard them. On OpenClaw 2026.12.24 the SQLite machine index, **not** authored `plugins.installs`, owns install records. If retired records are present, first review the host's supported doctor import on a copy, verify the records survived, then repeat preflight. The script does not edit the index or forge an artifact digest.

4. **Review the private diff.** Confirm one entry per component, unchanged disabled states, hook decisions, settings and unrelated values. Check `plugins.allow`, `plugins.deny`, slots, tool policy including wildcard matches, agent/provider/sender restrictions and `tools.gatewayPolicy.actions`. Compare effective access for each role; stop on any unexpected access. Review configuration outside this file separately, including automation-specific allowlists. Do not change arbitrary prompt text or SecretRefs by global replacement.
5. **Replace, do not overlay.** With the Gateway stopped, use the supported installer in an isolated maintenance environment to replace each old package with the approved, verified version and same channel. Keep the previous artifact and install record in the rollback snapshot. Use the host's installation records for the new artifacts, not a stale legacy path or checksum. An actual installed old ID takes precedence over its alias. Verify that only one generation is discoverable, including explicit load paths. Merge the reviewed settings into the installation's config without losing unrelated installer changes. Check the resolver and parent plugin directories are not writable by group or others. Do not start with old provider ownership or enable a previously disabled service.
6. **Validate and restart.** Check configuration and install records before startup. On a controlled start verify single service ownership, unchanged Work archive, account selection, permissions and callback protocol, and intact Vault history. Test a synthetic old and new call, an explicit denial, an existing SecretRef and a new UUID reference. Run `openclaw secrets audit --check --allow-exec` and `openclaw secrets reload` privately only after reviewing the configured executables. Check again after a full restart. Resume normal writes and schedules only after sign-off.

## Rollback

Stop writers and preserve a separate snapshot of any new changes. Restore the **whole matching pre-upgrade snapshot**, including the previous binaries, install index, original configuration and provider ownership, plugin stores and sidecars, KDBX, keyring and callback settings. A binary downgrade alone is unsafe. Never overlay two versions of a database or discard post-cutover writes; reconcile any such changes before resuming. Verify one old service per enabled product, old tool calls and denials, existing Work data, and a synthetic SecretRef before resuming traffic. If a credential changed outside this snapshot, reconcile it with the service owner; a local restore does not undo external actions.

## Release gates

- Run the [repository checks](../README.md#develop), including the synthetic upgrade/restart suite and offline package checks. CI uses the declared SDKs. Repeat migration tests against the release host SDK, for example `FREDBOT_TEST_OPENCLAW=/absolute/openclaw npm run test:migration`. Tests use built plugin entries and executable SecretRefs with a fixture registry, not a running Gateway. Before rollout, rehearse on a disposable installation on the deployment host with the signed release artifacts. Verify installer and index ownership, callback and keyring continuity, old and new SecretRefs, allowed and denied calls, UI and automations after a full restart, and restoration of the matching pre-upgrade snapshot. Record versions and redacted pass/fail counts, **never values**.
- Before publishing, an administrator must rename https://github.com/fdsholdings/falcon-suite to https://github.com/fdsholdings/fredbot-suite and check redirects, remotes and source provenance. Coordinate provisioning templates with https://github.com/fdsholdings/fredbot-backend and schedule each installation's migration and rollback window. Keep existing listings available for rollback. No release or rollout is implied by a passing PR.
- Verify namespace ownership, available versions and previous submissions in ClawHub. Use the same listing for both channels: prereleases `X.Y.Z-preview.N` get `preview`; stable `X.Y.Z` gets `latest`. Keep Config's independent Agent Loop version. From a clean, pushed commit run `node scripts/stage.mjs <work|link|vault|config> <preview|production> <version>`. The default includes ClawHub's publish dry run; `--check` stops after local package checks. Only an approved release adds `--publish`. Verify the registry scan and reinstall before updating links or provisioning. A corrective production release needs a higher version.
- Keep aliases for **one compatibility release**. Before removing them update stored prompts, skills, automations, integration presets, policy lists and external provisioners. Verify no legacy calls or integration IDs remain and rehearse `legacyTools: false`. Retain provider **aliases** referenced by any SecretRef. Legacy **storage selection and keyring access** must outlive tool aliases until separately backed up, migrated and verified. Review `git grep -in falcon` for compatibility constants, tests, historical records and old URLs; no old customer-facing brand should return.

Tracking: https://github.com/fdsholdings/falcon-suite/issues/81 · https://github.com/fdsholdings/falcon-suite/issues/56 · https://github.com/fdsholdings/falcon-suite/issues/57 · https://github.com/fdsholdings/falcon-suite/issues/58 · https://github.com/fdsholdings/falcon-suite/issues/59 · https://github.com/fdsholdings/falcon-suite/issues/60 · https://github.com/fdsholdings/falcon-suite/issues/61
