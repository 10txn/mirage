#!/usr/bin/env node
// Entry point. Agent hooks run on every tool call, so "mirage hook <agent>" skips loading the
// rest of the CLI (the detection engine is slow to load) and answers straight away.
if (process.argv[2] === 'hook') {
  const { runHook, AGENTS } = await import('./protect.js');
  const agent = process.argv[3] ?? '';
  if (!(AGENTS as string[]).includes(agent)) {
    process.stderr.write(`mirage: unknown agent "${agent}"\n`);
    process.exit(1);
  }
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  const r = await runHook(agent as 'claude', Buffer.concat(chunks).toString('utf8'));
  if (r.stdout) process.stdout.write(r.stdout + '\n');
  if (r.stderr) process.stderr.write(r.stderr + '\n');
  process.exitCode = r.code;
} else {
  await import('./main.js');
}
