// Installed by "mirage protect on". Remove it with "mirage protect off".
// Blocks pi's own tools from reading files the project protects, so the agent reads them
// through mirage (read_redacted) and only ever sees fakes.
import { spawnSync } from "node:child_process";

const MIRAGE = __MIRAGE_COMMAND__ as string[];

export default function (pi: any) {
  pi.on("tool_call", async (event: any, ctx: any) => {
    const payload = JSON.stringify({ toolName: event.toolName, input: event.input, cwd: ctx?.cwd ?? process.cwd() });
    const r = spawnSync(MIRAGE[0], [...MIRAGE.slice(1), "hook", "pi"], { input: payload, encoding: "utf8", timeout: 10_000 });
    if (r.status === 2) return { block: true, reason: (r.stderr || "Blocked by mirage").trim() };
    return undefined;
  });
}
