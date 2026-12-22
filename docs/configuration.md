# Configuration

## The project context: `sdp-toolkit.config.json`

The skills never assume a tenant, a data location or a ticketing system. They read the project
context from `sdp-toolkit.config.json` at the root of the project you open in Claude Code, ask you
for what is missing, and save your answers there. The same file is read by every SDP plugin, so a
value given once is not asked again.

- Keep it out of Git (add it to `.gitignore`): it describes your environment.
- Never put a secret in it. Tokens come from the CLI sign-in (`sem auth token`, `gh auth`) or from
  environment variables.

Manage it with the tool shipped in the plugin (`<plugin>` is the folder where Claude Code installed
the plugin; the skills find it themselves):

```
node <plugin>/tools/toolkit-config.mjs check <skill> [--data-product <Name>]   # what is missing, exit 1 if anything
node <plugin>/tools/toolkit-config.mjs doctor <skill> [--data-product <Name>]  # CLIs, sign-in, context, roles, data locations
node <plugin>/tools/toolkit-config.mjs set <key> <value>                       # save one value
node <plugin>/tools/toolkit-config.mjs get <key>
node <plugin>/tools/toolkit-config.mjs show
```

`<skill>` is `dq-report`, `governance-check` or `reference-data`. `--file <path>` (or the
`SDP_TOOLKIT_CONFIG` environment variable) points to another file. `set` refuses a key the toolkit
does not read and names the closest one (`--force` saves it anyway).

### Keys

| Key | Meaning | Used by |
|---|---|---|
| `tenant.url` | URL of the Semarchy tenant of your data products, `https://<tenant>.semarchy.net`, no path | all, when a tenant is read |
| `tenant.semProfile` | `sem` profile signed in to `tenant.url` (`sem profiles`), passed as `-p` to every `sem` call; optional, the active profile otherwise | all |
| `referentials.url` | URL of the tenant that holds GovernanceRules and ReferenceData, when it is not `tenant.url`; optional | governance-check, reference-data, dq-report |
| `referentials.semProfile` | `sem` profile signed in to `referentials.url`; optional (default: `tenant.semProfile` when both URLs are the same tenant, else the active profile) | same |
| `governanceRules.dataLocation` | Data location of the GovernanceRules data product | governance-check (report), dq-report (optional) |
| `governanceRules.mcpServer` | Name of its MCP server in Claude Code (`claude mcp list`) | governance-check (required), dq-report (optional) |
| `governanceRules.entity` | Entity holding the rules, default `GovernanceRule` | dq-report |
| `governanceRules.inForceFilter` | SemQL filter of the rules in force, default `LifecycleStatus = 'APPROVED'` | dq-report |
| `referenceData.dataLocation` | Data location of the ReferenceData data product | reference-data (required), dq-report (optional) |
| `referenceData.mcpServer` | Name of its MCP server, if any | optional |
| `ticketing.system` | `github`, `jira` or `none` | dq-report |
| `ticketing.github.repo` | `owner/name` of the repository that receives the tickets | dq-report, when github |
| `ticketing.jira.site`, `ticketing.jira.project`, `ticketing.jira.issueType` | Jira site URL, project key, issue type (default `Task`) | dq-report, when jira |
| `dataProducts.<Name>.folder` | Folder of the data product (holds `src/<Name>`) | dq-report |
| `dataProducts.<Name>.dataLocation` | Data location where it is deployed for test | dq-report |
| `dataProducts.<Name>.mcpServer` | Its MCP server name, if any | dq-report (optional) |

Example:

```json
{
  "tenant": { "url": "https://<tenant>.semarchy.net" },
  "governanceRules": { "dataLocation": "GOVERNANCE_RULES", "mcpServer": "governance-rules" },
  "referenceData": { "dataLocation": "REFERENCE_DATA" },
  "ticketing": { "system": "github", "github": { "repo": "<owner>/<name>" } },
  "dataProducts": { "Supplier": { "folder": ".", "dataLocation": "SUPPLIER_DEV" } }
}
```

### Referentials on another tenant

By default everything is on `tenant.url`. When the shared referentials (GovernanceRules and
ReferenceData) live on another tenant than the data products you design, set `referentials.url`
and give each tenant its own `sem` profile, so that no one has to switch the active profile:

```
sem auth login -p team    --url https://<team-tenant>.semarchy.net
sem auth login -p shared  --url https://<shared-tenant>.semarchy.net
node <plugin>/tools/toolkit-config.mjs set tenant.url https://<team-tenant>.semarchy.net
node <plugin>/tools/toolkit-config.mjs set tenant.semProfile team
node <plugin>/tools/toolkit-config.mjs set referentials.url https://<shared-tenant>.semarchy.net
node <plugin>/tools/toolkit-config.mjs set referentials.semProfile shared
```

What goes where:

| Call | Target |
|---|---|
| Rules in force read by `build.mjs --write-rules`, implementations reported by `scan_rule_implementations.py --push`, contributions sent from the report (`contribute.mjs`), ReferenceData reads and proposals (`refdata.mjs`, `lookup-bundle.mjs --check-tenant`, reference checks of `profile.mjs`) | `referentials.url`, `referentials.semProfile` |
| Records of the data product (`profile.mjs` REST sources), consumer data locations of `refdata.mjs copy-codes`, `resubmit` and `explain`, REST clients created by `refdata.mjs clients` (they point to `referentials.url`) | `tenant.url`, `tenant.semProfile` |

`doctor` checks each profile against its URL, and the data locations and roles on their own tenant.
The MCP servers of the referentials are registered with the URL of their tenant
(`https://<shared-tenant>.semarchy.net/mcp/<DataLocation>/mcp`).

### Environment variables

| Variable | Used for |
|---|---|
| `JIRA_EMAIL`, `JIRA_API_TOKEN` | Jira tickets from the data quality report (in the environment or in a `.env` file of the project, never in Git) |
| `REFDATA_LOOKUP_KEY` | API key of the REST clients created by `refdata.mjs clients` (role `ReferenceDataReader`); or `--key-file` |
| `SDP_TOOLKIT_CONFIG` | Another path for the project context file |

## Semarchy roles

Create the roles on the tenant before the first deployment of a data product (Platform
administration › Roles, or `sem dm admin roles set <Role> -i <file>`), then assign them to users
(`sem dm admin users assign <user> <Role>`, or your identity provider's role mapping). A role
assignment takes about two minutes to apply. The `emails` field of a role only lists notification
addresses: it does not give the role to anyone.

### GovernanceRules

| Role | For |
|---|---|
| `GovernanceOwner` | Governance office lead: approves, rejects and retires rules |
| `GovernanceSteward` | Rule authors; also the integration role that loads data through the REST API |
| `GovernanceReader` | Data product designers: reads the rules in force |
| `GovernanceAgent` | AI agents reading the rules through MCP: rules in force only |
| `GovernanceContributor` | Reports rule implementations and proposes missing rules (governance-check, dq-report) |

The review workflows need at least one user holding `GovernanceSteward` and one holding
`GovernanceOwner`, or their tasks fail with "Candidates are required".

### ReferenceData

| Role | For |
|---|---|
| `ReferenceDataOwner` | Approves new codes and mappings |
| `ReferenceDataSteward` | Maintains the code sets |
| `ReferenceDataReader` | Reads the codes and mappings (also the role of the lookup API key) |
| `ReferenceDataAgent` | AI agents |
| `ReferenceDataContributor` | Proposes missing mappings, codes and requests (reference-data, dq-report) |

The *Mapping review* and *Reference change* workflows need a user holding `ReferenceDataSteward`
and one holding `ReferenceDataOwner`.

### Your own user

To deploy a data product you need a role that the data product grants and that you hold (on
SaaS, typically `semarchyAdmin`). To send contributions, hold the contributor role of the target
data product (or its steward role). `toolkit-config.mjs doctor <skill>` lists the roles you hold
when your user can read them.
