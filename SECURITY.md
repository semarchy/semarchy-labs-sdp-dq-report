# Security

## Reporting a vulnerability

Do not open a public issue. Contact Semarchy through your usual Semarchy channel and mention
"Semarchy Labs: SDP data quality report".

## What the plugin does and does not do

- It never asks for, stores, prints or passes credentials. Authentication goes through the CLIs'
  own sign-in (`sem auth login`, `gh auth login`) or environment variables you set yourself
  (`JIRA_EMAIL`, `JIRA_API_TOKEN` for Jira tickets).
- The project context file, `sdp-toolkit.config.json`, holds names and URLs only, never a secret.
- Every write to a tenant is shown first as a dry run and sent only after you confirm it. What is
  sent lands as a record waiting for review (proposed, submitted or in review), never as certified
  data.
- Use it against sandbox or test environments only.

## Before you share a log or a snippet

Remove tenant URLs, tokens, user names and any business data.
