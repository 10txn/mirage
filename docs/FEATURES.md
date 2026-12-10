# Feature map

One row per user-visible behaviour. Verification agents use this as a script and a marking rubric. The MIR-8 rows come from `docs/specs/mir-8-ner-model/02-spec.html`.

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
