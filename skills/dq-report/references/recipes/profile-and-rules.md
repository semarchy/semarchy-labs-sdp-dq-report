# Profile and governance rules

Recipe of the dq-report skill ([SKILL.md](../../SKILL.md)). Read it to run the profile and read the rules in force. Section numbers are those the rest of the skill cites.

## 1. Profile (fixed checks)

```
node <plugin>/tools/profile.mjs --config <DP folder>/dq-report/profile-config.json
```

It writes `profile.json` in the output folder of the configuration: the record count per source and
one finding per check, with its definition, count, counts per source and examples with their source
ID. Never edit `profile.json`. When the data product has an MCP server, cross-check one or two
examples in the loaded data through it, so the owner sees the report is about that data.

## 2. Read the governance rules

Write `rules.json` (the rules in force) in the output folder, over REST:

```
node <plugin>/tools/build.mjs --dir <output folder> --write-rules
```

This is the main path: give `rules.json` to the auditors and to the build. The MCP server
(`governanceRules.mcpServer`, `getGDEntityList` on GovernanceRule) is only for reading a few rules
by code: a client truncates a long list (a test run: 65 rules, 15 offloaded), so never build `rules.json`
from an MCP answer. Only these codes are accepted by
the check: rules not in force are refused. Never call getDataProductModel there. Pick, for each
finding, the codes that cover it. When no rule covers a case, give `"rules": []`: the report shows it
as a governance gap.
