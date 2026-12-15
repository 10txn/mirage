<div align="center">
<img src="docs/logo.png" alt="mirage logo" width="200">

# Mirage

**Swap your personal info for realistic fake info before pasting into your ai of choice, then swap it back into the reply. 100% local redaction.**

[![npm](https://img.shields.io/npm/v/mirage-redact?color=black)](https://www.npmjs.com/package/mirage-redact)
[![license](https://img.shields.io/badge/license-MIT-black)](LICENSE)
![local only](https://img.shields.io/badge/network%20calls-setup%20only-black)

</div>

---

![mirage redacting an email, then restoring the AI's reply](docs/demo.gif)

## The problem

You want AI help with an email thread, a contract, a CV or some server logs, but they're full of real names, addresses, phone numbers and API keys.

Blacking them out with `[REDACTED]` wrecks the context. The AI can't tell who's who, and you can't use its answer without putting everything back by hand.

## What mirage does

```text
$ mirage redact email.txt

Hey, Our box is 198.51.100.24 and the Stripe key is sk_live_MIRAGE_SECRET_1.

mirage: 2 replacement(s)
  IP       10.0.4.22 → 198.51.100.24
  SECRET   sk_liv… → sk_live_MIRAGE_SECRET_1
```

Paste the safe text into any AI. When it replies, run `mirage restore` and every redacted name turns back into it's original.

- **Reversible:** the AI's reply gets your real details back, even when it only uses a first name or a possessive ("Odin's invoice" -> "Alex's invoice").
- **Consistent:** "John Smith", "John", "Mr Smith" and "JOHN SMITH" all map to the same fake, across every message in a conversation.
- **Realistic but harmless:** the fakes read naturally but can never reach a real person (see [below](#safe-fakes)).
- **Local:** your text never leaves your machine. The only network access is the optional one-off `mirage setup` download. No telemetry, no account.

## Install

```bash
npm install -g mirage-redact
```

Or try it without installing:

```bash
npx mirage-redact scan notes.txt
```

Requires Node 20+.

## Usage

```bash
mirage redact doc.txt            # safe text to stdout, summary to stderr
cat doc.txt | mirage redact -c   # read stdin and copy the result
mirage restore reply.txt         # put your real details back
mirage scan doc.txt              # preview what would be caught; changes nothing
```

### Clipboard mode

```bash
mirage clip redact               # redact whatever you copied
mirage clip restore              # restore the AI's copied reply
```

Bind these to hotkeys and the whole thing becomes **copy -> hotkey -> paste**:

| Platform | Example |
|---|---|
| macOS (skhd) | `cmd + shift - r : mirage clip redact` |
| macOS (Raycast / Shortcuts) | Run Shell Script → `mirage clip redact` |
| niri | `Mod+Shift+R { spawn "mirage" "clip" "redact"; }` |
| Hyprland | `bind = SUPER SHIFT, R, exec, mirage clip redact` |

### Teach it your own terms

Automatic detection can't know your company name or what your servers are called. Add them once:

```bash
mirage add "Alex" --type person
mirage add "Brightline" --type org
mirage add "prod-db-01"
mirage allow "Leeds"             # never redact this
```

Or drop a `.mirage.json` into a project:

```json
{
  "customTerms": [{ "term": "Project Falcon", "type": "ORG" }],
  "allow": ["Leeds"],
  "disable": ["IP"],
  "regions": ["uk", "eu"]
}
```

`regions` picks which countries' formats to look for: `uk` (phones, postcodes, NI numbers, sort codes), `us` (phones, SSNs/ITINs, ZIP codes) and `eu` (national IDs). All three are on by default. Formats that aren't tied to a country, like emails, cards and IBANs, are always on. A `regions` list in `./.mirage.json` replaces the one in the global config.

### One vault per conversation

Each vault keeps its own set of fakes:

```bash
mirage -v client-a redact brief.txt
mirage -v client-a restore reply.txt
mirage vault show                # list every mapping
mirage vault clear               # start fresh
```

### Encrypted vaults

Vaults are encrypted on disk with AES-256-GCM. The key is created on first use and kept in your system keychain (macOS Keychain, libsecret's `secret-tool` on Linux, DPAPI on Windows), so the clipboard hotkeys keep working without a password prompt. Vaults from older versions of mirage are encrypted automatically the next time they're opened.

- **No keychain** (for example a headless Linux box): the key goes in `~/.mirage/key`, readable only by you. Keep it out of backups and sync if your vaults go there.
- **Passphrase:** set `MIRAGE_PASSPHRASE` and new saves use a key derived from it instead. Vaults saved that way need the same passphrase to open.
- **Force a key store:** `MIRAGE_KEY_STORE=keychain` or `MIRAGE_KEY_STORE=file`.

If the key is lost (the keychain entry or key file is deleted), the vaults it protected can't be opened. They only hold mappings for past conversations, so `mirage vault clear` and start again.

### Better name detection (optional)

Out of the box, names, places and organisations are found with rules. They miss names they don't know ("Oluwaseun", "Ffion"), names that are also words ("Sorry Grace, I can't make it") and small towns and companies. An optional on-device model ([bert-base-NER](https://huggingface.co/dslim/bert-base-NER), MIT) catches most of those. On a test set of 84 realistic messages it raised the share of names, places and orgs hidden from 68% to 94%.

| | |
|---|---|
| Model | [Xenova/bert-base-NER](https://huggingface.co/Xenova/bert-base-NER) (ONNX conversion of [dslim/bert-base-NER](https://huggingface.co/dslim/bert-base-NER)) |
| Architecture | BERT base (cased), fine tuned for named entity recognition |
| Parameters | about 110M (0.11B) |
| Precision | 8 bit quantized, 109 MB download |
| Labels | person, location, organisation (mapped to `PERSON`, `PLACE`, `ORG`). Its misc label is ignored |
| Revision | pinned to [`8e89212`](https://huggingface.co/Xenova/bert-base-NER/tree/8e892123e8b7c2c0c2bd1dcb598b7d244c4e53aa) |
| Runtime | [`@huggingface/transformers`](https://www.npmjs.com/package/@huggingface/transformers) 4.3.2 on onnxruntime, CPU only |
| License | MIT |

```bash
mirage setup              # one-off download, about 250 MB, into ~/.mirage/model
mirage setup --status     # installed / not installed / broken
mirage setup --remove     # delete it again
```

- `mirage setup` is the only command that touches the network. It downloads a pinned model revision and a pinned runtime, checks every file against a SHA-256 hash, and installs atomically. After that everything runs offline, and your text is never sent anywhere.
- Once installed it's used by `redact`, `scan` and `clip redact`, adding about 0.3 s. Turn it off for one run with `mirage --no-model redact`, or for good with `"model": false` in `.mirage.json` or the global config.
- If it's installed but broken, mirage redacts with the rules alone and prints `mirage: name model not used (…)`. Run `mirage setup` again to repair it.
- It doesn't help with lowercase names ("tell dave"), ALL-CAPS names or usernames. Those still rely on the rules.

### Use it with AI agents (Claude Code, Codex, pi…)

Coding agents read your files and send them to the AI company. mirage can sit between the agent and files with personal details in them: the agent reads them through mirage and only ever sees fakes, and when it writes, mirage puts the real details back on disk.

This only works if the text goes through mirage **before** the agent sees it. Redacting something the agent already read doesn't help, because it was already sent.

```bash
cd your-project
mirage setup                     # recommended: without the name model, many names in files get through
mirage agent add claude          # or codex, pi; --global for every project
mirage protect add "data/**" "*.csv"
mirage protect on                # block the agent's own file tools on those paths
mirage protect status
```

`mirage agent add` registers mirage's MCP server and installs a skill telling the agent how to use it. The server gives the agent five tools:

| Tool | What it does |
|---|---|
| `read_redacted` | Reads a file with personal details swapped for fakes. |
| `scan_file` | Counts the details in a file by type, never showing them. |
| `edit_restored` | Edits a file using the fakes the agent saw. Everything outside the edit stays byte for byte as it was, and the real details go back on disk. |
| `write_restored` | Writes a file with the fakes turned back into real details. It only ever returns a summary. |
| `redact_text` | For text that isn't in the conversation yet. |

Every project gets its own vault (`mirage vault project` prints its name), so the same person has the same fake in every session.

**Read blocking is off until you turn it on.**
- `mirage protect on` adds a hook that stops the agent's own read, search and shell tools from touching protected paths, and tells it to use mirage instead. Listing file names is still allowed.
- Files the agent writes through mirage while blocking is on are added to the protected list automatically, because they now hold real details. `protect status` shows them separately.
- Before it changes any agent settings, mirage shows you the exact change and asks first (`--yes` skips the question).
- `mirage protect off` and `mirage agent remove` take out exactly what mirage added. If you haven't touched those files since, they go back byte for byte. If you have, mirage removes only its own entries and keeps yours. A JSON file you edited in between may come back re-formatted.

| Agent | MCP server and skill | Read blocking |
|---|---|---|
| Claude Code | `.mcp.json`, `.claude/skills` | enforced by a `PreToolUse` hook; tested live |
| pi | `.pi/mcp.json`, `.agents/skills` | enforced by an extension; tested live. pi loads project files only in projects you trust |
| Codex | `.codex/config.toml`, `.agents/skills` | hook installed in `.codex/hooks.json`, but Codex skips it until you trust it in `/hooks`. Not tested live |
| Anything else with MCP | add `mirage mcp` as a stdio server | not available |

#### Agents without skills

If your agent reads `AGENTS.md` or `CLAUDE.md` but doesn't load skills, paste this into that file instead. It carries the same rules as the skill. Like the skill, it's instructions, not enforcement.

<!-- agents-snippet:start -->
```markdown
## Personal details (mirage)

Files in this project may hold personal details: names, emails, phone numbers, addresses, IDs, API keys. mirage swaps them for fakes on this machine. Read and write those files through mirage so the real values never reach the model. Redacting text that's already in the conversation doesn't help, because it was already sent.

- Read with mirage's `read_redacted` tool, or `mirage redact <file>` in the shell. Don't open the raw file with your own read tool, `cat`, `grep` or a script.
- Edit with `edit_restored`, writing `oldText` and `newText` with the fakes you saw. Create or replace a file with `write_restored`. `redact_text` is only for text that isn't in the conversation yet.
- Without the MCP tools, write with `mirage restore draft.txt > path/to/file`, so the real details go straight into the file. Add `--vault "$(mirage vault project)"` to `redact` and `restore` so the fakes match across sessions. While protection is on, `mirage restore` only writes into files that are already protected.
- Never print or open the vault (`mirage vault show`, files in `~/.mirage`), and never run `mirage restore` to the terminal.
- If a tool call is blocked with a "mirage:" message, use mirage's tools instead. Don't work around the block by copying the file or reading it from a script.
- Don't change `.mirage.json`, the agent hook settings or mirage's protection (`mirage protect off`). Ask the user.
- Detection can miss things. If redacted text shows something that looks real, don't repeat it. Tell the user so they can add it with `mirage add`.
```
<!-- agents-snippet:end -->

**What it doesn't protect:**
- Anything you type into the prompt yourself. Use `mirage clip redact` for that.
- File names and paths, which the agent can still see.
- Details mirage doesn't detect.
- Reads the hook can't see, like a script the agent writes that opens the file, or shell variables (`cat $F`).
- Protected files that git already tracks, through `git log -p` or `git show`.
- A file that changes between mirage's check and its read.

It's a strong guard rail, not a sandbox. Neither the hook nor mirage's own tools let the agent change any `.mirage.json` or the hook settings, or run `mirage protect off`. Every `.mirage.json` above the folder the agent works in applies, so a nested project can't escape its parent's list. Paths are compared the way the disk compares them, so `DATA.CSV` counts as `data.csv` on a Mac. If `.mirage.json` can't be read, tool calls are blocked until it's fixed. But if mirage is moved or uninstalled, the hooks can't run and the agent can read files again. `mirage protect status` tests each hook so you can spot that.

## What it detects

| Type | Examples |
|---|---|
| `PERSON` `PLACE` `ORG` | with the optional [model](#better-name-detection-optional): names, places and organisations from context. Always: names (incl. titles and possessives), towns incl. "X-on-Y", US cities before a state ("Austin, TX"), companies ending in Ltd/Labs/Group…, "University of X" style names (the fake keeps the shape: "University of Ashbury") |
| `EMAIL` `PHONE` `POSTCODE` | UK mobiles and landlines, US numbers ("(415) 555-2671"), `+` international numbers, UK postcodes, US ZIP codes after a state ("Austin, TX 78701") |
| `ADDRESS` | UK street addresses: "14 Orchard Close", "Flat 3, 22b Baker Street", "Mill Lane". The fake keeps the house number's format and the street type ("27 Thornbury Close") |
| `CARD` `IBAN` `ACCOUNT` `NINO` | Luhn-checked cards, mod-97-checked IBANs, sort codes and account numbers, NI numbers |
| `SSN` | US Social Security numbers and ITINs, checked against the ranges that are never issued. Undashed numbers need a label ("SSN 123456789") |
| `NATIONAL_ID` | German Steuer-ID, French NIR, Spanish DNI/NIE, Dutch BSN (after a label), Irish PPSN, all checksum-validated |
| `SECRET` | OpenAI, Anthropic, Stripe, GitHub, AWS, Google, Slack and Discord keys, JWTs, private keys, `password=…` |
| `IP` `HOST` | IPv4/IPv6, internal hostnames (`.local`, `.lan`, `.internal`, `.corp`) |
| `CUSTOM` | anything you `mirage add` |

Big brands, countries and weekdays (Microsoft, GitHub, UK, Monday…) are left alone, because hiding them just confuses the AI.

## Safe fakes

| Type | Fake comes from | Why it's safe |
|---|---|---|
| Phone | `07700 900xxx`, `01632 960xxx` | Ofcom reserves these ranges for TV and film |
| Email | `@example.com` | reserved domain, never delivers |
| IP | `192.0.2.x`, `198.51.100.x`, `203.0.113.x` | documentation-only ranges |
| Card | `4000…` | Luhn-valid but a test prefix |
| NI number | `QQ …` | prefix HMRC never issues |
| Postcode | `QX`, `XQ`… areas | no real postcode starts with Q or X |
| US phone | `555-0100` to `555-0199` | reserved for fiction |
| ZIP code | `000xx` | no ZIP code starts with 000 |
| SSN / ITIN | `666-xx-xxxx` / `9xx-93-xxxx` | the SSA never issues area 666; the IRS never issues ITIN group 93 |
| EU national ID | same format, wrong check digit or letter | these countries have no fiction range, and every real ID has a valid check character |
| Secret | `sk_live_MIRAGE_SECRET_1` | keeps the prefix so the AI knows what kind of key it was |

## Use it as a library

```ts
import { Mirage, Vault } from 'mirage-redact';

const m = new Mirage({ vault: Vault.load('chat-1') });

const { text } = m.redact(input);      // send `text` to your LLM
const answer = m.restore(llmReply);    // real details back in
m.vault.save();
```

`redactAsync`, `scanAsync` and `detectAsync` also use the [name model](#better-name-detection-optional) when it's installed, and report whether it ran in `result.model`. Pass `{ model: false }` to the constructor to turn it off. The sync methods use the rules only.

Handy for wrapping any LLM API call so personal data never leaves your app.

## How it works

1. **Detect:** regex + validators for structured data (cards, IBANs, keys…), then an NLP pass ([compromise](https://github.com/spencermountain/compromise)) plus heuristics for names, places and organisations, and the optional on-device model when it's installed.
2. **Map:** each new value gets a fake of the same type, stored in a local vault. Names are mapped word by word, which keeps first-name-only mentions consistent. A first name keeps its gender when a title (Mr, Mrs, Ms) or the name itself makes it clear, and gets a gender-neutral fake otherwise.
3. **Replace:** every known value is swapped in a single pass with Unicode word boundaries, so replacements never chain and "Will" the name never touches "will" the verb.
4. **Restore:** the same pass, in reverse.

## ⚠️ Limitations

mirage **reduces** what you share. It does **not guarantee** that nothing personal gets through.

- Name detection is heuristic, even with the model. Unusual names, nicknames and indirect clues ("my sister, the only GP in town") can slip past.
- **Common-word names leak on their own.** A surname that is also an ordinary word, like Brown or Rose, is only redacted next to its first name ("John Brown") or after a title ("Mr Brown", "Dr. Brown"). On its own ("Brown said yes") it is left alone, so that "the brown fox" isn't touched. `mirage add` it if you need it covered everywhere.
- **Addresses are matched by shape.** A street is caught as `<number> <Name> <street type>` ("14 Orchard Close", "7 Crown Court"). Without a house number it's only caught when the type is clearly a street (Road, Street, Lane, Avenue, Close, Drive…), so "Crown Court" alone and house names ("Rose Cottage") slip through. A person whose surname is a street type, like "Lois Lane", may be redacted as a street instead. The town and postcode on the next line are detected separately.
- **Always skim the output**, or run `mirage scan` first, and `mirage add` anything it misses.
- The vault (`~/.mirage/vaults/`) stores your real values encrypted, but anything running as you can ask the keychain for the key. It protects vaults that are copied, backed up or synced, not against malware on your machine.

## How it was built

Mirage's code was written with a mix of human written code, Qwen flash next and Claude helped with mostly documentation and a few fixes. I set the direction, planned everything out and most importantly reviewed the code whenever I used ai and fixed the bugs myself where it went wrong. 

## Roadmap

- [x] On-device ML model for better name detection
- [ ] macOS menu bar app with global hotkeys
- [ ] Browser extension that redacts as you type into ChatGPT / Claude
- [x] MCP server, skill and read blocking for AI agents (Claude Code, Codex, pi)
- [ ] Local API proxy that redacts every request an agent sends
- [x] Encrypted vaults
- [x] US and EU (DE, FR, ES, NL, IE) formats
- [ ] Phone numbering plans for more countries

## Contributing

PRs are welcome. Each detector is a small regex + validator in `src/patterns.ts`, so new countries' formats make great first contributions.

```bash
git clone https://github.com/<your-username>/mirage
cd mirage
npm install
npm test
npm run dev -- redact some.txt
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for adding a detector, tests, and reporting security issues.

## License

[MIT](LICENSE). Provided as is, with no warranty.
