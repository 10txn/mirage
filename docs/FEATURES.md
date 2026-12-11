# Feature map

One row per user-visible behaviour. Verification agents use this as a script and a marking rubric. The MIR-8 rows come from the MIR-8 spec (kept out of the repo).

| Behaviour | Where | How to reach it | Expected result |
|---|---|---|---|
| Install name model | CLI | `mirage setup` | Downloads, verifies and installs to `~/.mirage/model/`, prints size, exit 0 |
| Re-run install | CLI | `mirage setup` when installed | "Already installed", no download, exit 0 |
| Repair broken install | CLI | Truncate the model file, then `mirage setup` | Reinstalls; status becomes `installed` |
| Offline redact | CLI | `sandbox-exec` with network denied + `mirage redact` | Model runs; same result as online |
| Model status | CLI | `mirage setup --status` | `installed` + revision + size / `not installed` / `broken: <reason>` |
| Remove model | CLI | `mirage setup --remove` | `~/.mirage/model/` removed; vaults and config untouched |
| Redact with model | CLI | `echo "Sorry Grace, I can't make it to Mark's party in Hove." \| mirage redact` | Grace, Mark and Hove replaced with fakes (Grace and Mark leak without the model) |
| Scan with model | CLI | `mirage scan` | Model detections highlighted |
| Clipboard redact with model | CLI | `mirage clip redact` | Clipboard redacted using the model |
| Rules only, one run | CLI | `mirage --no-model redact` | Same output as v0.3.0 |
| Rules only, config | `.mirage.json` | `{"model": false}` | Same output as v0.3.0; model not loaded |
| Broken model fallback | CLI | Corrupt model file, then `mirage redact` | Rules-only redaction, one stderr warning, exit 0 |
| Library async | API | `await new Mirage().redactAsync(text)` | Uses the model when installed |
| Library sync | API | `new Mirage().redact(text)` | Rules only; unchanged |
| Name evaluation | npm script | `npm run eval:names` | Hidden/missed/false-positive table, rules only and rules + model |

## AI agents (MIR-14)

From the MIR-14 spec (kept out of the repo).

| Behaviour | Where | How to reach it | Expected result |
|---|---|---|---|
| MCP server | CLI | `mirage mcp` (stdio) | Five tools: `read_redacted`, `scan_file`, `redact_text`, `write_restored`, `edit_restored` |
| Read a file with fakes | MCP | `read_redacted {path}` | Header `[mirage: N details replaced in …, vault p-…]` then the file with fakes; no real values |
| Count details | MCP | `scan_file {path}` | Counts by type only, never values |
| Write real details back | MCP | `write_restored {path, text, overwrite?}` | File on disk has the real details; result is only `Wrote … (N details restored).` |
| Edit with fakes | MCP | `edit_restored {path, oldText, newText}` | Only the edited region changes; the rest is byte-identical |
| Ambiguous fake | MCP | new text contains a fake that is also ordinary text in the file | Refused, nothing changed |
| Unsafe paths | MCP | `../x`, symlink out, `~/.mirage/*`, folder, >5 MB, binary, non-UTF-8 | Refused with a clear error; no absolute project path in it |
| No name model | MCP | tools without `mirage setup` | Header says the name model isn't installed and names may get through |
| Project vault | CLI | `mirage vault project` | Prints `p-<folder>-<hash>`; agents use it by default |
| Set up an agent | CLI | `mirage agent add claude\|codex\|pi [--global]` | Shows the change, asks, then writes the MCP entry and the skill |
| No terminal, no --yes | CLI | `mirage agent add claude </dev/null` | Prints the plan, changes nothing, exit 1 |
| Undo agent setup | CLI | `mirage agent remove` | Files back byte for byte (or only mirage's entries removed if you edited them) |
| Agent status | CLI | `mirage agent status` | Which agents are set up here / globally |
| Protect paths | CLI | `mirage protect add "data/**"` / `remove` | `"protect"` in `./.mirage.json` |
| Turn blocking on | CLI | `mirage protect on [--agent …]` | Hook (Claude, Codex) or extension (pi) installed after consent |
| Blocked read | Claude Code / pi | Read / `cat` / `grep -r` on a protected path | Denied with a message pointing at `read_redacted` |
| Allowed | Claude Code / pi | `ls`, Glob, `find -name`, `mirage redact <file>`, mirage MCP tools | Not blocked |
| Written files protected | MCP + protect on | `write_restored` a new file | Added to `"protectWritten"`; shown separately in `protect status` |
| Blocking status | CLI | `mirage protect status` | Per agent: `enforced`, `installed, needs trust` (Codex), `broken: …`, `not installed` |
| Turn blocking off | CLI | `mirage protect off` | Hooks removed exactly; files byte-identical if untouched |
| Global protect key | `~/.mirage/config.json` | `{"protect": [...]}` | Error: only works in a project's `.mirage.json` |
