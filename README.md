# Fredbot Suite

Four separately installable OpenClaw plugins. Choose the ones you need. Each has its own listing, version and settings.

- [Fredbot Work](packages/work/README.md) — keep **Goals** across conversations, review **Suggestions**, and see projects, tasks and activity. Tracking or adopting an idea does not authorize work. OpenClaw's session goal still controls the current run.
- [Fredbot Config](packages/config/README.md) — review an agent's role, communication and behavior settings. Changes apply to eligible turns, not past messages. Memory storage and recall belong to your selected provider.
- [Fredbot Tools](packages/link/README.md) — connect existing services, choose access and see which account belongs to whom. The source directory is still `packages/link`.
- [Fredbot Vault](packages/vault/README.md) — keep credentials in a KeePassXC database and use SecretRefs in OpenClaw configuration. Retrieving a value is not permission to use it.

## Install or upgrade

**Existing installation?** Read the [release notes, migration map and rollback procedure](docs/suite-rebrand.md) first. Do not install both generations. Vault provider ownership must change **before** starting the replacement, even when every SecretRef stays the same.

New listing names for use **after release**:

```sh
openclaw plugins install clawhub:@fdsouvenir/fredbot-work
openclaw plugins install clawhub:@fdsouvenir/fredbot-config
openclaw plugins install clawhub:@fdsouvenir/fredbot-tools
openclaw plugins install clawhub:@fdsouvenir/fredbot-vault
```

Install only the components you want. Use `@preview` after a package name for an approved preview. The native Control UI requires **Settings → Labs → Custom plugin UI** (`gateway.controlUi.experimental.customPlugins: true`). Tools also needs [operator provisioning](packages/link/README.md#operator-provisioning) for integrations with application credentials.

## Develop

Use Node 24.16 or later, with dev dependencies installed. From the repository root:

```sh
npm ci --include=dev
npm run format:check
npm run build
npm run validate
npm test
npm run test:migration
npm run stage:check
```

Migration tests use synthetic data. To test another compatible SDK, set `FREDBOT_TEST_OPENCLAW` to the absolute path of an installed OpenClaw package before running `npm run test:migration`. Staging checks build disposable copies and inspect package contents without contacting ClawHub. They do not publish.

## Reference

[Work](docs/work-spec.md) · [Work commands](docs/work-commands.md) · [Agent Loop](docs/fredbot-agent-loop.md) · [Tools](docs/link-spec.md) · [Callback Worker](workers/link-callback/README.md) · [Vault](docs/vault-spec.md) · [Release process](docs/suite-rebrand.md#release-gates)
