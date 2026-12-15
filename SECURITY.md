# Security policy

## Supported versions

Only the latest release on npm gets security fixes. Run `npm i -g mirage-redact@latest` before reporting, in case it's already fixed.

## Reporting a vulnerability

Please don't open a public issue. Report it privately from this repo's **Security** tab with **Report a vulnerability**.

Include the mirage version, your OS, the agent if one was involved (Claude Code, Codex, pi), and the smallest input or steps that show the problem. Use made-up details in your report, never your own.

## What counts

Anything that gets a real value somewhere it shouldn't go, for example:

- real details reaching the AI after redaction, from text, a file or a tool result
- a way around the read blocking hook or extension while protection is on
- an agent changing `.mirage.json`, the hook settings or turning protection off
- reading a vault without its key, or the key leaking from the keychain or `~/.mirage/key`
- `mirage setup` installing a file that doesn't match its pinned hash

Detection misses (a name or number mirage didn't spot) aren't security bugs. Open a normal issue for those, with fake data.
