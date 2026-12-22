# Context

Recipe of the dq-report skill ([SKILL.md](../../SKILL.md)). Read it first, every time: the project context and the profile configuration. Section numbers are those the rest of the skill cites.

## 0. Context: read it, ask for what is missing

The project context lives in `sdp-toolkit.config.json` at the project root (git-ignored; template
`sdp-toolkit.config.example.json`). Run:

```
node <plugin>/tools/toolkit-config.mjs check dq-report --data-product <DataProduct>
```

If you do not know the data product yet, ask which one first (list the `dataProducts` keys of the
context and the `src/<Name>` folders you find). For **every key it reports missing, ask the user**
— one grouped round of questions, never a guess, never a value copied from an example — and save
each answer with `node <plugin>/tools/toolkit-config.mjs set <key> <value>`:

| Key | Ask | Hint to give |
|---|---|---|
| `tenant.url` | URL of the Semarchy tenant | `https://<tenant>.semarchy.net`, no path |
| `tenant.semProfile` | `sem` profile signed in to it | optional; `sem profiles` lists them |
| `referentials.url`, `referentials.semProfile` | Tenant and `sem` profile of GovernanceRules and ReferenceData, when they are not on `tenant.url` | optional; never asked unless the user says the referentials are on another tenant. Rules, ReferenceData reads and contributions then go there |
| `governanceRules.dataLocation` | Data location of the GovernanceRules data product, if the company has one | optional: read the rules in force (REST, read only) |
| `governanceRules.mcpServer` | Name of its MCP server in Claude Code, if registered | optional; `claude mcp list` shows it |
| `referenceData.dataLocation` | Data location of the ReferenceData data product | needed only by reference checks; empty otherwise |
| `dataProducts.<DP>.folder` | Folder of the data product | holds `src/<DP>` |
| `dataProducts.<DP>.dataLocation` | Data location where it is deployed for test | the report says it profiles that data |
| `dataProducts.<DP>.mcpServer` | Its MCP server name, if any | used to cross-check examples |
| `ticketing.system` | Where tickets go: `github`, `jira` or `none` | use AskUserQuestion with these three options |
| `ticketing.github.repo` | GitHub repository `owner/name` | when github; `gh auth status` must be signed in |
| `ticketing.jira.site`, `ticketing.jira.project`, `ticketing.jira.issueType` | Jira site URL, project key, issue type (default Task) | when jira; the user sets `JIRA_EMAIL` and `JIRA_API_TOKEN` in `.env` or the environment |

Never ask for or write a token, password or API key: the scripts use `sem auth token`, `gh auth`
or environment variables. Run the check again until it prints `context complete`.

The **profile configuration** says what is profiled: `<DP folder>/dq-report/profile-config.json`.
If it does not exist, **propose the checks** (§ 0b) before anything else. Once the user has approved
them, the configuration is fixed, so two reports compare.
