---
name: mirage
description: Read and edit files that hold personal details (names, emails, phone numbers, addresses, IDs, API keys) without the real values ever reaching the model. Use before opening customer data, exports, logs, CSVs, emails, CVs or anything a .mirage.json marks as protected, and whenever a tool call is blocked with a "mirage:" message.
---

# mirage

mirage swaps personal details for realistic fakes on this machine, and swaps them back when you write. You see consistent fakes ("Daniel Okafor", "d.okafor@example.net"); the real values stay on disk.

Text only stays private if it never enters the conversation. Redacting something you have already read does not help: it has already been sent.

## With the mirage MCP tools (preferred)

- **Read** a file that may hold personal details with `read_redacted` (`path`, optional `startLine`/`endLine`), not your own read tool or `cat`.
- **Check** a file with `scan_file`: counts by type, never values.
- **Edit** such a file with `edit_restored`. Write `oldText` and `newText` with the fakes `read_redacted` showed you. `oldText` must appear once.
- **Create or replace** a file with `write_restored` (`overwrite: true` to replace). The fakes you wrote become the real details on disk.
- `redact_text` is only for text that isn't in the conversation yet.

## Without MCP (shell only)

```bash
mirage redact path/to/file             # read: prints the file with fakes
mirage restore draft.txt > path/to/out # write: fakes back to real details, straight into the file
```

Use the project vault so fakes match across sessions: add `--vault "$(mirage vault project)"`.

While protection is on, `mirage restore` may only write into a file that is already protected. Prefer `write_restored`, which protects the file it writes.

## Rules

- Never print or open the vault (`mirage vault show`, files in `~/.mirage`), and never run `mirage restore` to the terminal. Restored text must go straight into a file.
- If a tool call is blocked with a "mirage:" message, the file is protected: use `read_redacted`, `edit_restored` or `write_restored` instead. Don't work around the block (copying the file, reading it from a script).
- Don't change `.mirage.json`, the agent hook settings or mirage's protection (`mirage protect off`); ask the user instead.
- Files you write through mirage while protection is on are added to the protected list automatically, because they now hold real details.
- Detection can miss things. If you spot something that looks real in redacted text, don't repeat it; tell the user so they can add it with `mirage add`.
- This skill is guidance, not enforcement. Protection is only enforced where the user turned on `mirage protect`.
