# Fredbot Suite rebrand

Issue #56 changes the suite name, root package name, repository metadata, and release
source provenance. It does not publish packages, migrate customer state, rename component
identities, or remove existing plugins. Falcon Dash is retired and is not a suite component.

## Product names

| Product        | Previous name | Implementation issue |
| -------------- | ------------- | -------------------- |
| Fredbot Suite  | Falcon Suite  | #56                  |
| Fredbot Tools  | Falcon Link   | #57                  |
| Fredbot Vault  | Falcon Vault  | #58                  |
| Fredbot Work   | Falcon Work   | #59                  |
| Fredbot Config | Falcon Agents | #60                  |

Compatibility and migration are tracked in #61. Plugin IDs and tool names remain backward
compatible for one release, as required by the master tracker. Do not mechanically replace
`falcon` in state paths, database names, environment variables, tools, package names, manifests,
or tests. Those names are contracts, and changing them requires the component/migration work.

## Repository administration

The target repository is `fdsholdings/fredbot-suite`. The administrator must rename
`fdsholdings/falcon-suite` after review and before a release uses the new source provenance.
This PR prepares URLs but does not perform the GitHub rename. GitHub redirects existing issue
and commit links after the rename. Refresh checkout remotes after the administrator completes it.

The root workspace is private, so renaming it does not publish a new npm package. Component npm
names are unchanged. The root lockfile names match the root manifest.

## Release naming audit

`scripts/stage.mjs` records `fdsholdings/fredbot-suite` as the source repository. It continues
staging each component under `.stage/<plugin-id>` and using the existing component listing
and `preview`/`latest` tags. None of those tags embeds the suite name; changing them here
would break compatibility. No publish command is run for this issue.

## Remaining Falcon references

The issue's repository-wide zero-Falcon check is a final-rollout target. It cannot be met in
suite-only #56 while preserving the scope of #57–61 and existing runtime contracts.

Use `git grep -in falcon` to audit all tracked occurrences. The remaining categories are:

- `packages/{link,vault,work}/`: existing product labels and docs (#57–59); package/plugin/tool
  IDs, exports, tests, schema/state paths, integration namespaces and configuration (#61).
- `workers/link-callback/`: deployed Worker identity, environment/configuration names and related
  tests; keep these stable pending the Tools and migration changes (#57, #61).
- `scripts/stage.mjs`: existing component release identities, pending #57–61.
- `package-lock.json`: existing component names and dependencies, pending #57–61.
- `.agents/skills/`, `.stitch/`, `docs/` and package READMEs: component instructions, existing
  design exports/specifications and historical rollout details; update component branding in
  #57–60 while retaining useful history and compatibility notes.
- Root `README.md` and this document: intentional old-name mapping, current install commands,
  compatibility instructions and the pending GitHub administrative rename.

The planned Config component is not present in this checkout; #60 owns its implementation.
