# Troubleshooting

Start with the doctor of the skill. It changes nothing and says what is missing:

```
node <plugin>/tools/toolkit-config.mjs doctor <skill>
```

| Symptom | Cause | What to do |
|---|---|---|
| "the sem sign-in has expired: run `sem auth login`" | The `sem` session is short-lived | Run `sem auth login`, then retry. Nothing was sent; the same command or button can be used again. Before a long session, check the remaining time with `doctor`. |
| `sem profile = tenant.url` (or `= referentials.url`) is MISSING in `doctor` | The `sem` profile of that target (`tenant.semProfile`, `referentials.semProfile`, else the active one) points to another tenant, or does not exist | `sem auth login -p <profile>` on the tenant of that URL, and set the profile in the context. Every REST call reads the tenant of its target's profile. |
| "the sem profile <p> is signed in to <url>, not <tenant.url> ... nothing was sent", or an HTTP 500 on every call | The `sem` profile used for that call is signed in to another tenant (the referentials use `referentials.url` and `referentials.semProfile` when set) | `sem profiles` lists the profiles and marks the active one with `*`. Run `sem auth login -p <profile>` for the tenant named in the message, set it in `tenant.semProfile` or `referentials.semProfile`, then retry. `doctor` detects it. |
| `sem-design` build or deploy refuses to sign in, although `sem` works | `sem-design` has its own sign-in, separate from `sem` | `sem-design auth login --url https://<tenant>.semarchy.net`, then retry. |
| The sign-in expires in the middle of a session | `sem` sign-ins last only a few minutes | `doctor` shows the remaining time and warns under 30 minutes; sign in again (`sem auth login`) before a long step. |
| `data location <name>`: not found, or not `DL_READY` | Wrong name in the context, a deployment in progress, or a failed deployment | `sem dm data-locations`; fix the value with `toolkit-config.mjs set`, or wait for the deployment to finish. |
| HTTP 403 when a proposal, a contribution or an implementation report is sent | Your user lacks the contributor role | Ask an administrator for `ReferenceDataContributor` or `GovernanceContributor`. Wait about two minutes after the assignment, then retry once; do not retry in a loop. |
| A review task fails with "Candidates are required" | Nobody holds the steward or owner role of the data product | Assign `...Steward` and `...Owner` to at least one user each (see [configuration](configuration.md#semarchy-roles)). |
| A named query or entity "does not exist", or a new attribute is missing in the answers, right after a deployment | Stale schema: the deployment was reported done before the data location used the new model | `sem dm data-locations get <name> --json` must show `DL_READY` and the new model version; deploy again if it does not. Then retry. |
| MCP server "needs authentication" or "failed" | The OAuth sign-in of the MCP server expired | In Claude Code, `/mcp` › the server › *Authenticate*. The skills fall back to the REST API meanwhile where they can. |
| MCP authentication fails with "Dynamic Client Registration rejected (HTTP 403) ... Policy 'Trusted Hosts'" | The tenant refuses dynamic client registration from Claude Code | Use a registered client instead: `claude mcp remove <server> -s user`, then `claude mcp add --transport http <server> <url> -s user --client-id claude-code-local --callback-port 38127`, and `/mcp` › *Authenticate*. If the client `claude-code-local` does not exist, an administrator creates it in *Platform administration › MCP authorization*: public client, redirect URIs `http://localhost:38127/callback` and `http://127.0.0.1:38127/callback`. |
| `git clone` fails on Windows with "Filename too long" | A path of the repository plus a deep clone folder exceeds 260 characters | `git config --global core.longpaths true`, then clone again; or clone to a short path (`C:\src`). |
| A test mapping or rule cannot be deleted | Referential records (mappings, rules, requests) are kept for audit and cannot be deleted | Never test sends on a shared data location: deploy a dedicated sandbox data location for tests and drop it afterwards. |
| `set <key>` refused: "is not a key the toolkit reads" | A typo in the key | Use the key the message proposes ([configuration](configuration.md#keys)). |
| `context ... MISSING` in `doctor` | The skill has not asked yet | Start the skill in Claude Code: it asks for each missing value and saves it. Or `toolkit-config.mjs set <key> <value>`. |
| `claude plugin marketplace add` fails with "Host key verification failed" or "SSH host key is not in your known_hosts file" | The marketplace was added as `owner/repo`, and Claude Code cloned it over SSH, which is not set up on this computer | Add it with its HTTPS URL: `claude plugin marketplace add https://github.com/semarchy/semarchy-labs-sdp-dq-report.git`. Do not answer the `ssh -T git@github.com` prompt unless you have an SSH key on GitHub. |
| `claude plugin install` does not find the plugin | The marketplace was not added, or under another name | `claude plugin marketplace list`; then `claude plugin install sdp-dq-report@semarchy-labs-sdp-dq-report`. |
| A new version of the plugin does not show | Claude Code runs a cached copy of the plugin | `claude plugin marketplace update semarchy-labs-sdp-dq-report`, then `claude plugin update sdp-dq-report@semarchy-labs-sdp-dq-report` and restart Claude Code. |

If the problem remains, open an issue with the output of `doctor` (remove the tenant URL and user
names first), the plugin version, and what you expected.
