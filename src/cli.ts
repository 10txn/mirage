#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { Command } from 'commander';
import pc from 'picocolors';
import { loadConfig, updateGlobalConfig } from './config.js';
import { Mirage } from './engine.js';
import { formatMB, installedBytes, installModel, removeModel, setupStatus } from './setup.js';
import { ENTITY_TYPES, isEntityType, type EntityType, type ModelUse, type Replacement } from './types.js';
import { Vault } from './vault.js';

process.stdout.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EPIPE') process.exit(0);
  throw err;
});

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

const TYPE_COLOURS: Record<EntityType, (s: string) => string> = {
  PERSON: pc.cyan,
  PLACE: pc.green,
  ORG: pc.blue,
  EMAIL: pc.magenta,
  PHONE: pc.magenta,
  POSTCODE: pc.green,
  ADDRESS: pc.green,
  CARD: pc.red,
  IBAN: pc.red,
  ACCOUNT: pc.red,
  NINO: pc.red,
  SSN: pc.red,
  NATIONAL_ID: pc.red,
  IP: pc.yellow,
  HOST: pc.yellow,
  SECRET: pc.red,
  CUSTOM: pc.white,
};

const err = (s: string) => process.stderr.write(s + '\n');

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) {
    err(pc.dim('Paste your text, then press Ctrl-D on a new line (Ctrl-Z then Enter on Windows).'));
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function readInput(file?: string): Promise<string> {
  return file ? readFileSync(file, 'utf8') : readStdin();
}

async function clipboard() {
  try {
    const mod = await import('clipboardy');
    return mod.default;
  } catch (e) {
    throw new Error(`Clipboard support is not available: ${(e as Error).message}`);
  }
}

async function clipRead(): Promise<string> {
  const cb = await clipboard();
  try {
    return await cb.read();
  } catch (e) {
    throw new Error(`Could not read the clipboard: ${(e as Error).message}`);
  }
}

async function clipWrite(text: string): Promise<void> {
  const cb = await clipboard();
  try {
    await cb.write(text);
  } catch (e) {
    throw new Error(`Could not write to the clipboard: ${(e as Error).message}`);
  }
}

/** Single-line display of a value; real secrets are cut short so they never hit the terminal. */
function display(type: EntityType, value: string, real = true): string {
  const flat = value.replace(/\s*\n\s*/g, ' ');
  if (type === 'SECRET' && real) return flat.length > 6 ? flat.slice(0, 6) + '…' : flat;
  return flat.length > 48 ? flat.slice(0, 47) + '…' : flat;
}

function pad(s: string, width: number): string {
  return s + ' '.repeat(Math.max(0, width - [...s].length));
}

function printSummary(replacements: Replacement[], direction: 'redact' | 'restore'): void {
  const groups = new Map<string, { r: Replacement; count: number }>();
  for (const r of replacements) {
    const key = `${r.type}\u0000${r.original}\u0000${r.fake}`;
    const g = groups.get(key);
    if (g) g.count++;
    else groups.set(key, { r, count: 1 });
  }
  if (groups.size === 0) {
    err(pc.dim(direction === 'redact' ? 'Nothing sensitive found.' : 'Nothing to restore.'));
  } else {
    const rows = [...groups.values()].map(({ r, count }) => {
      const from = direction === 'redact' ? r.original : r.fake;
      const to = direction === 'redact' ? r.fake : r.original;
      return [
        r.type,
        display(r.type, from, direction === 'redact'),
        display(r.type, to, direction === 'restore'),
        count > 1 ? `×${count}` : '',
      ];
    });
    const w = [0, 1, 2].map((i) => Math.max(...rows.map((row) => [...row[i]].length), i === 0 ? 4 : 8));
    err(pc.bold(`${pad('TYPE', w[0])}  ${pad(direction === 'redact' ? 'ORIGINAL' : 'FAKE', w[1])}    ${direction === 'redact' ? 'FAKE' : 'ORIGINAL'}`));
    for (const [type, from, to, count] of rows) {
      const colour = TYPE_COLOURS[type as EntityType];
      // Pad the last column only when a count follows it: pc.dim('') still emits escape codes,
      // so trailing padding can't be trimmed off afterwards.
      const tail = count ? `${pad(to, w[2])} ${pc.dim(count)}` : to;
      err(`${colour(pad(type, w[0]))}  ${pad(from, w[1])}  ${pc.dim('→')} ${tail}`);
    }
  }
  if (direction === 'redact') err(pc.yellow('Always skim the result: automatic detection can miss things.'));
}

function vaultName(cmd: Command): string {
  return (cmd.optsWithGlobals() as { vault: string }).vault;
}

function engine(cmd: Command): Mirage {
  // --no-model sets model to false; otherwise leave it to the config (default on).
  const { model } = cmd.optsWithGlobals() as { model?: boolean };
  return new Mirage({ vault: Vault.load(vaultName(cmd)), config: loadConfig(), model: model === false ? false : undefined });
}

/** One stderr line when the model is installed but didn't run. */
function warnModel(model: ModelUse): void {
  if (model.error) err(pc.yellow(`mirage: name model not used (${model.error}). Run "mirage setup" to repair it, or use --no-model.`));
}

const program = new Command();
program
  .name('mirage')
  .description('Swap personal info for realistic fakes before pasting into an AI, then swap it back. 100% local.')
  .version(pkg.version, '-V, --version')
  .option('-v, --vault <name>', 'vault to use (one per conversation)', 'default')
  .option('--no-model', "don't use the name model, even if it's installed")
  .showHelpAfterError();

program
  .command('redact [file]')
  .description('replace personal info with fakes (reads stdin if no file)')
  .option('-c, --copy', 'also copy the result to the clipboard')
  .option('-q, --quiet', 'no summary on stderr')
  .option('--json', 'print {text, replacements} as JSON')
  .action(async (file: string | undefined, opts: { copy?: boolean; quiet?: boolean; json?: boolean }, cmd: Command) => {
    const input = await readInput(file);
    const m = engine(cmd);
    const { model, ...result } = await m.redactAsync(input);
    m.save();
    warnModel(model);
    if (opts.json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    else process.stdout.write(result.text);
    if (opts.copy) await clipWrite(result.text);
    if (!opts.quiet && !opts.json) {
      if (process.stdout.isTTY && !result.text.endsWith('\n')) process.stdout.write('\n');
      err('');
      printSummary(result.replacements, 'redact');
      if (opts.copy) err(pc.green('Copied to clipboard.'));
    }
  });

program
  .command('restore [file]')
  .description('put the real details back into an AI reply (reads stdin if no file)')
  .option('-c, --copy', 'also copy the result to the clipboard')
  .action(async (file: string | undefined, opts: { copy?: boolean }, cmd: Command) => {
    const input = await readInput(file);
    const result = engine(cmd).restore(input);
    process.stdout.write(result.text);
    if (opts.copy) {
      await clipWrite(result.text);
      err(pc.green('Copied to clipboard.'));
    }
  });

program
  .command('scan [file]')
  .description('show what would be redacted, without changing or saving anything')
  .action(async (file: string | undefined, _opts: unknown, cmd: Command) => {
    const input = await readInput(file);
    const { detections, spans, model } = await engine(cmd).scanAsync(input);
    warnModel(model);
    let out = '';
    let cursor = 0;
    for (const s of spans) {
      out += input.slice(cursor, s.start) + pc.inverse(TYPE_COLOURS[s.type](input.slice(s.start, s.end)));
      cursor = s.end;
    }
    out += input.slice(cursor);
    process.stdout.write(out.endsWith('\n') ? out : out + '\n');
    process.stdout.write('\n');
    if (detections.length === 0) {
      process.stdout.write(pc.dim('Nothing sensitive found.\n'));
      return;
    }
    const w = Math.max(...detections.map((d) => d.type.length));
    for (const d of detections) {
      process.stdout.write(`${TYPE_COLOURS[d.type](pad(d.type, w))}  ${display(d.type, d.value)} ${pc.dim(`(${d.source})`)}\n`);
    }
  });

const clip = program.command('clip').description('redact or restore the clipboard in place');
clip
  .command('redact')
  .description('replace the clipboard with a redacted copy')
  .action(async (_opts: unknown, cmd: Command) => {
    const input = await clipRead();
    const m = engine(cmd);
    const { model, ...result } = await m.redactAsync(input);
    m.save();
    warnModel(model);
    await clipWrite(result.text);
    printSummary(result.replacements, 'redact');
    err(pc.green('Clipboard redacted.'));
  });
clip
  .command('restore')
  .description('replace the clipboard with the real details restored')
  .action(async (_opts: unknown, cmd: Command) => {
    const input = await clipRead();
    const result = engine(cmd).restore(input);
    await clipWrite(result.text);
    printSummary(result.replacements, 'restore');
    err(pc.green('Clipboard restored.'));
  });

program
  .command('setup')
  .description('install the optional name model (one-off download, about 250 MB)')
  .option('--status', 'show whether the model is installed')
  .option('--remove', 'delete the model and its runtime')
  .action(async (opts: { status?: boolean; remove?: boolean }) => {
    if (opts.status && opts.remove) throw new Error('use --status or --remove, not both');
    if (opts.remove) {
      err(removeModel() ? 'Removed the name model.' : 'The name model is not installed.');
      return;
    }
    if (opts.status) {
      const s = setupStatus();
      if (s.state === 'installed') process.stdout.write(`installed (revision ${s.revision.slice(0, 7)}, ${formatMB(installedBytes())})\n`);
      else if (s.state === 'missing') process.stdout.write('not installed\n');
      else process.stdout.write(`broken: ${s.reason}\n`);
      return;
    }
    const r = await installModel({ log: (line) => err(pc.dim(line)) });
    if (r.state === 'already') err(`Already installed (revision ${r.revision.slice(0, 7)})`);
    else err(pc.green(`Installed (${formatMB(r.bytes)})`));
  });

const vault = program.command('vault').description('manage vaults');
vault
  .command('list')
  .description('list saved vaults')
  .action(() => {
    const names = Vault.list();
    if (names.length === 0) err(pc.dim('No vaults yet.'));
    for (const n of names) process.stdout.write(`${n}  ${pc.dim(`${Vault.load(n).entries.length} entries`)}\n`);
  });
vault
  .command('show')
  .description('show the mappings in a vault')
  .action((_opts: unknown, cmd: Command) => {
    const v = Vault.load(vaultName(cmd));
    if (v.entries.length === 0) process.stdout.write(pc.dim('Vault is empty.\n'));
    const w = Math.max(4, ...v.entries.map((e) => e.type.length));
    for (const e of v.entries) {
      const arrow = e.direction === 'both' ? '↔' : '←';
      process.stdout.write(
        `${TYPE_COLOURS[e.type](pad(e.type, w))}  ${e.original.replace(/\n/g, '⏎')}  ${pc.dim(arrow)}  ${e.fake.replace(/\n/g, '⏎')}\n`,
      );
    }
    process.stdout.write(pc.dim(`\n${v.path}\n`));
  });
vault
  .command('clear')
  .description('delete every mapping in a vault')
  .action((_opts: unknown, cmd: Command) => {
    const v = Vault.load(vaultName(cmd));
    v.clear();
    err(pc.green(`Cleared vault "${v.name}".`));
  });

program
  .command('add <term>')
  .description('always redact this term (saved in the global config)')
  .option('-t, --type <type>', `entity type: ${ENTITY_TYPES.join(', ')}`, 'CUSTOM')
  .action((term: string, opts: { type: string }) => {
    const type = opts.type.toUpperCase();
    if (!isEntityType(type)) throw new Error(`Unknown type "${opts.type}". Use one of: ${ENTITY_TYPES.join(', ')}`);
    updateGlobalConfig((cfg) => {
      cfg.customTerms = cfg.customTerms.filter((t) => t.term.toLowerCase() !== term.toLowerCase());
      cfg.customTerms.push(type === 'CUSTOM' ? { term } : { term, type });
    });
    err(pc.green(`Will always redact "${term}" (${type}).`));
  });

program
  .command('allow <term>')
  .description('never redact this term (saved in the global config)')
  .action((term: string) => {
    updateGlobalConfig((cfg) => {
      if (!cfg.allow.some((a) => a.toLowerCase() === term.toLowerCase())) cfg.allow.push(term);
    });
    err(pc.green(`Will never redact "${term}".`));
  });

program.parseAsync(process.argv).catch((e: unknown) => {
  err(pc.red(`mirage: ${e instanceof Error ? e.message : String(e)}`));
  process.exit(1);
});
