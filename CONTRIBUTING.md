# Contributing to mirage

Thanks for helping. Bug reports, new formats and fixes are all welcome. For anything bigger than a bug fix or a new detector, open an issue first so we can agree on the approach before you write it.

## Setup

You need Node 20 or newer.

```bash
git clone https://github.com/<your-username>/mirage
cd mirage
npm install
npm test
npm run dev -- redact some.txt   # run the CLI from source
```

`npm run build` compiles to `dist/`. You don't need it for tests or `npm run dev`.

## Keep real data out

mirage exists to keep personal details private, so its repo shouldn't hold any.

- Use made up people in tests, fixtures and issues. For structured values, use the same safe ranges the fakes use (see [Safe fakes](README.md#safe-fakes)): `07700 900xxx` phones, `@example.com` emails, `192.0.2.x` IPs and so on.
- If a bug only shows up with real text, cut it down and swap the details for invented ones before you paste it anywhere. Check that it still fails.
- Don't run experiments against your own `~/.mirage`. Point mirage at a scratch folder, and keep the vault key in a file instead of the keychain:

  ```bash
  export MIRAGE_HOME="$(mktemp -d)" MIRAGE_KEY_STORE=file
  ```

  The tests do this for you through `useTempHome()` in `test/helpers/home.ts`.

## Where things are

| Path | What's in it |
|---|---|
| `src/patterns.ts` | Regex detectors for structured data: emails, phones, cards, keys, postcodes |
| `src/ids.ts` | Check-digit validators for national IDs |
| `src/nlp.ts` | Name, place and organisation detection |
| `src/fakes.ts` | Fake values for each type |
| `src/engine.ts` | Detect, map and replace; restore |
| `src/vault.ts`, `src/keystore.ts` | Encrypted vaults and where their key lives |
| `src/mcp.ts` | The MCP server's tools |
| `src/protect.ts` | The hook that blocks agents reading protected files |
| `src/agents.ts`, `src/ledger.ts` | Installing into agent settings, and undoing it exactly |
| `skills/mirage/SKILL.md` | The skill agents load |
| `eval/names/` | A hand-labelled set of messages for scoring name detection |

## Adding a detector

New countries formats make good first contributions.

1. Add an entry to `DETECTORS` in `src/patterns.ts` a regex with the `g` flag, plus a `validate` function if the format has a check digit (put the check in `src/ids.ts`). Give it a `region` if it only applies to some countries, so it doesn't fire for everyone.
2. Make sure the fake for that type can't be a real value. Every fake in `src/fakes.ts` comes from a reserved range, a prefix that's never issued, or a wrong check digit. If your format has none of those, say so in the PR and we'll work one out.
3. Add tests in `test/engine.test.ts` for values it should catch, near misses it should leave alone (wrong check digit, too short, a normal number of the same length) and a round trip back to the original.
4. Add a row to the README's detection and safe fakes tables.

`test/differential.test.ts` checks that rules only detection still matches v0.3.0's output. If your detector changes it, explain why in the PR instead of regenerating the fixture.

## Tests

- `npm test` runs everything. Run `npx tsc --noEmit` too. Tests don't type check.
- Prefer tests that drive the real thing end to end (the CLI, the MCP server over stdio, the hook as a process) over tests of private helpers. Property tests that use `rng()` from `test/helpers/home.ts` stay repeatable.
- If a test is flaky, find out why. Don't add sleeps, retries or skips to get it passing.
- The tests for the on device model only run with it installed: `mirage setup`, then `MIRAGE_TEST_MODEL=1 npm test`.
- If you change name, place or organisation detection, run `npm run eval:names` before and after, and put both scores in the PR.

## Changes to agent protection

`src/protect.ts`, `src/mcp.ts` and the hook templates decide what an agent can read, so treat changes there as security changes.

- For every way around the hook you close, add a test to "protect: ways around the hook" in `test/protect.test.ts`. Also add one showing that ordinary work (`ls`, `git status`, editing other files) still goes through.
- Real values must never appear in an MCP tool result. `test/mcp.e2e.test.ts` checks this. Keep it passing.
- If a change leaves a known gap, add it to "What it doesn't protect" in the README.

## Pull requests

- Keep each PR to one change.
- Write commit subjects in the imperative ("Detect Italian codice fiscale"), and use the body to say why.
- In the PR, say how you checked it: which tests, and anything you ran by hand.
- Don't bump the version in `package.json`. Releases are done separately.

## Security issues

If you find a way to get real values past mirage (for example, a way around the read-blocking hook or a tool result that leaks a value), please don't open a public issue. Report it privately through the repo's **Security** tab, using **Report a vulnerability**.

## License

By contributing, you agree that your work is released under the [MIT License](LICENSE).
