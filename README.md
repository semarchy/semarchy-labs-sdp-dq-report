# Semarchy Labs: SDP data quality report

![Semarchy Labs: SDP data quality report](docs/assets/banner.png)

> **Semarchy Labs: experimental.** This plugin is not a Semarchy product and is not covered by
> Semarchy Support. Use it in sandbox environments only, and review everything it generates or
> sends before any deployment.

A Claude Code plugin (`sdp-dq-report`, version 0.5.4) that produces the **data quality report
of a Semarchy Data Platform data product** for its owner: the same checks and the same numbers
every time, a business reading of each finding, and one button per recommended ticket that pushes
it to your ticketing system (GitHub, Jira, or copy).

- The checks are proposed from a catalog of MDM check types (completeness, validity, reference,
  consistency, cross-entity, uniqueness, temporal, source), approved by you, then fixed in a
  profile configuration: two reports on the same data compare.
- A script counts; the agent never counts. Specialised auditors (one per family of checks) read
  the numbers in parallel and write what they mean, the impact and the fix.
- A check refuses an incomplete report (a finding without a ticket, a count that differs from the
  profile...). The report is served locally; **you** push the tickets you keep.
- It reads CSV or JSON exports (no tenant needed to profile files), or the records loaded in a
  data location (REST, read only).

## Semarchy Labs status

- **Experimental.** Skills, checks and tools may change or be removed at any time, without notice.
- **No support, no fix commitment.** Not covered by Semarchy Support, SLAs or maintenance
  agreements.
- **May break with new releases** of the Semarchy Data Platform.
- **Sandboxes only.** Use it with test or synthetic data, not against production environments.
- **You stay responsible.** AI agents can produce incorrect output. Review every finding and
  ticket before acting on it.
- **Your agent, your provider.** The plugin runs inside your own Claude Code; what it sends to its
  model provider depends on your settings.
- **Issues are not support requests.** See [CONTRIBUTING.md](CONTRIBUTING.md).

## Prerequisites

- [Claude Code](https://docs.claude.com/en/docs/claude-code). Tested with Claude Code, in full agent
  sessions. Other agents have not been tested.
- Node.js 20 or later.
- The Semarchy Platform CLI, `sem`, signed in (`sem auth login`), when the report reads a tenant
  (loaded data, reference data, governance rules):
  https://docs.semarchy.com/saas/guides/admin/install-platform-cli
- A Semarchy Data Platform tenant with a sandbox data location, for loaded data.
- Recommended: the **sdp-data-product** plugin
  ([semarchy-labs-dataproduct-design-ai-assistant](https://github.com/semarchy/semarchy-labs-dataproduct-design-ai-assistant)),
  to implement the tickets you keep in the data product.
- For GitHub tickets: `gh`, signed in (`gh auth login`). For Jira tickets: `JIRA_EMAIL` and
  `JIRA_API_TOKEN` in your environment or in a `.env` file of the project.

## Install

```bash
claude plugin marketplace add https://github.com/semarchy/semarchy-labs-sdp-dq-report.git
claude plugin install sdp-dq-report@semarchy-labs-sdp-dq-report
claude plugin list
```

Restart Claude Code. The skill `dq-report` and the agent `dq-auditor` are then available.

## First result in 10 minutes

1. Create an empty folder, copy [examples/supplier-files](examples/supplier-files) into it as
   `sources/`, and open Claude Code there.
2. Ask: *"Produce the data quality report of the supplier files in sources/, for a data product
   named Supplier. Tickets: none."*
3. Answer the few questions the skill asks (tenant, data location, approval of the proposed
   checks). It profiles the files, audits them, checks the report and gives you a local URL.
4. Open the URL: the findings, their counts and examples, and one ticket per recommended rule.

The full walkthrough, with the ticket push and the contributions, is in
[docs/tutorial.md](docs/tutorial.md).

## With the other SDP plugins (optional)

The plugin works alone. With them, it does more; none is a dependency.

| Installed and configured | What the report adds |
|---|---|
| [sdp-governance](https://github.com/semarchy/semarchy-labs-sdp-governance) (GovernanceRules data location known) | Findings cite the governance rules in force; missing rules can be proposed for review |
| [sdp-reference-data](https://github.com/semarchy/semarchy-labs-sdp-reference-data) (ReferenceData data location known) | Reference checks use the governed code sets and mappings; missing mappings and codes can be proposed for review |
| sdp-data-product | Implements the tickets you keep (validations, enrichers, matching) |

## Documentation

- [Tutorial](docs/tutorial.md): from the demo files to a report, a ticket and a contribution.
- [Configuration](docs/configuration.md): the project context file and the Semarchy roles.
- [Troubleshooting](docs/troubleshooting.md).
- The skill itself: [skills/dq-report/SKILL.md](skills/dq-report/SKILL.md); check types:
  [check catalog](skills/dq-report/references/check-catalog.md).

## Other agents

The skill is a plain `SKILL.md` and the tools are command-line scripts: another agent can follow
the skill and run the tools from this folder. Plugin installation and parallel subagents are
Claude Code features; elsewhere the skill audits the families one after the other.

## License

Apache-2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE). The Semarchy CLIs are separate products
under their own license agreements; they are not included.
