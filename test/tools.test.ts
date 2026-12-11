import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadMessages } from '../eval/names/score.js';
import { LOCK_RENEW_MS, withLockFile, withVault } from '../src/lock.js';
import { MirageTools } from '../src/mcp.js';
import { matchesGlob, projectRoot, projectVaultName, resolveSafe } from '../src/project.js';
import { Vault } from '../src/vault.js';
import { rng, tempDir, useTempHome } from './helpers/home.js';

const FIRST = ['Priya', 'Oluwaseun', 'Grace', 'Tom', 'Siobhan', 'Mateusz', 'Aisha', 'Gareth'];
const LAST = ['Patel', 'Okafor', 'Mbeki', 'Hargreaves', 'Pugh', 'Delaney', 'Kowalski', 'Whitfield'];
const FILLER = ['Thanks for the update.', 'See the notes below.', 'The meeting moved to Thursday.', 'Invoice 4471 is overdue.', 'Cheers,', '', '  indented line', 'tabs\tand\tsuch'];

/** A random file mixing names, emails, phones, postcodes and filler. */
function genFile(seed: number): string {
  const r = rng(seed);
  const lines: string[] = [];
  const n = 3 + r.int(12);
  for (let i = 0; i < n; i++) {
    const f = r.pick(FIRST);
    const l = r.pick(LAST);
    switch (r.int(6)) {
      case 0:
        lines.push(`From: ${f} ${l} <${f.toLowerCase()}.${l.toLowerCase()}@bluewater.co.uk>`);
        break;
      case 1:
        lines.push(`Call ${f} on 07${700 + r.int(299)} ${100000 + r.int(899999)} about it.`);
        break;
      case 2:
        lines.push(`Ship to ${10 + r.int(80)} Orchard Close, Leeds LS${1 + r.int(20)} ${1 + r.int(9)}AB`);
        break;
      case 3:
        lines.push(`Dear Mr ${l},`);
        break;
      default:
        lines.push(r.pick(FILLER));
    }
  }
  return lines.join(r.int(4) === 0 ? '\r\n' : '\n') + (r.int(2) ? '\n' : '');
}

describe('read_redacted, write_restored and edit_restored', () => {
  useTempHome();
  const root = tempDir('mirage-tools-');
  mkdirSync(join(root, '.git'), { recursive: true });
  const tools = () => new MirageTools({ root, model: false });

  /** write_restored(read_redacted(file)) must give the file back, or refuse for the one documented reason. */
  async function roundTrip(t: MirageTools, file: string, original: string, dir = root): Promise<'same' | 'refused'> {
    const read = await t.readRedacted(file);
    const body = read.text.slice(read.text.indexOf('\n') + 1);
    try {
      await t.writeRestored(file, body, true);
    } catch (e) {
      expect((e as Error).message).toMatch(/one of mirage's fakes but also ordinary text/);
      expect(readFileSync(join(dir, file), 'utf8')).toBe(original);
      return 'refused';
    }
    expect(readFileSync(join(dir, file), 'utf8'), file).toBe(original);
    return 'same';
  }

  it('round trip: write_restored of what read_redacted returned reproduces the file byte for byte', async () => {
    const t = tools();
    mkdirSync(join(root, 'gen'), { recursive: true });
    const results: string[] = [];
    for (let seed = 1; seed <= 40; seed++) {
      const file = `gen/${seed}.txt`;
      const original = genFile(seed);
      writeFileSync(join(root, file), original);
      results.push(await roundTrip(t, file, original));
    }
    expect(results.filter((r) => r === 'refused').length).toBeLessThanOrEqual(2);
  });

  it('the eval messages round trip too, with one shared project vault', async () => {
    const t = tools();
    mkdirSync(join(root, 'eval'), { recursive: true });
    const results: string[] = [];
    for (const m of loadMessages()) {
      const file = `eval/${m.id}.txt`;
      writeFileSync(join(root, file), m.text);
      results.push(await roundTrip(t, file, m.text));
    }
    expect(results.filter((r) => r === 'refused').length).toBeLessThanOrEqual(4);
  });

  it('edit_restored changes only the edited region', async () => {
    const t = tools();
    let edits = 0;
    for (let seed = 100; seed < 140; seed++) {
      const file = `gen/e${seed}.txt`;
      const original = genFile(seed);
      writeFileSync(join(root, file), original);
      const read = await t.readRedacted(file);
      const redacted = read.text.slice(read.text.indexOf('\n') + 1);
      // Pick a line that appears once and edit it.
      const sep = redacted.includes('\r\n') ? '\r\n' : '\n';
      const lines = redacted.split(sep);
      const r = rng(seed);
      const candidates = lines.filter((l) => l.length > 3 && redacted.indexOf(l) === redacted.lastIndexOf(l));
      if (candidates.length === 0) continue;
      const line = r.pick(candidates);
      await t.editRestored(file, line, `${line} [edited]`);
      edits++;
      const after = readFileSync(join(root, file), 'utf8');
      const origLines = original.split(sep);
      const afterLines = after.split(sep);
      expect(afterLines.length).toBe(origLines.length);
      const changed = afterLines.map((l, i) => (l === origLines[i] ? -1 : i)).filter((i) => i >= 0);
      expect(changed.length, `seed ${seed}`).toBe(1);
      expect(afterLines[changed[0]]).toBe(`${origLines[changed[0]]} [edited]`);
    }
    expect(edits).toBeGreaterThan(30);
  });

  it('edit_restored leaves ordinary text that equals a fake alone, and refuses new text that is ambiguous', async () => {
    const vaultName = projectVaultName(root);
    // A fake that is also ordinary text in the file: restoring it blindly would turn that text into the real value.
    const v = Vault.load(vaultName);
    v.add({ type: 'CUSTOM', original: 'Project Nightjar', fake: 'the blue folder' });
    v.save();
    writeFileSync(join(root, '.mirage.json'), JSON.stringify({ customTerms: ['Project Nightjar'] }));
    const text = 'Project Nightjar files are in the blue folder.\nSecond line.\n';
    writeFileSync(join(root, 'collide.txt'), text);
    const t = tools();
    await t.editRestored('collide.txt', 'Second line.', 'Changed.');
    expect(readFileSync(join(root, 'collide.txt'), 'utf8')).toBe('Project Nightjar files are in the blue folder.\nChanged.\n');
    await expect(t.editRestored('collide.txt', 'Changed.', 'See the blue folder.')).rejects.toThrow(/"the blue folder", which is one of mirage's fakes/);
    expect(readFileSync(join(root, 'collide.txt'), 'utf8')).toBe('Project Nightjar files are in the blue folder.\nChanged.\n');
    writeFileSync(join(root, '.mirage.json'), '{}');
  });

  it('a real value that equals an earlier fake still gets its own fake', async () => {
    // Its own project: in the shared one, earlier tests' random fakes can also turn up in this
    // file's text, and then mirage (correctly) refuses as ambiguous.
    const own = tempDir('mirage-tools-imogen-');
    mkdirSync(join(own, '.git'));
    const t = new MirageTools({ root: own, model: false });
    // Make "Imogen" a fake for someone, then read a file where Imogen is a real person.
    const v = Vault.load(projectVaultName(own));
    v.add({ type: 'PERSON', original: 'Henrietta', fake: 'Imogen' });
    v.save();
    writeFileSync(join(own, 'imogen.txt'), 'Dear Imogen Clarke, thanks for your order.\n');
    const read = await t.readRedacted('imogen.txt');
    expect(read.text).not.toContain('Imogen Clarke');
    expect(await roundTrip(t, 'imogen.txt', 'Dear Imogen Clarke, thanks for your order.\n', own)).toBe('same');
  });

  it('a fake the agent saw keeps meaning the fake, even after the same value turned up as a real one', async () => {
    const own = tempDir('mirage-tools-fake-');
    mkdirSync(join(own, '.git'));
    const t = new MirageTools({ root: own, model: false });
    const v = Vault.load(projectVaultName(own));
    v.add({ type: 'PERSON', original: 'Bartholomew', fake: 'Leopold' });
    v.save();
    writeFileSync(join(own, 'leopold.txt'), 'Leopold signed it.\n');
    const read = await t.readRedacted('leopold.txt');
    expect(read.text).not.toMatch(/^Leopold signed/m);
    // The agent writes about "Leopold", the fake it was shown for Bartholomew.
    const r = await t.redactText('Leopold will call back.');
    expect(r.text).toContain('Leopold will call back.');
    await t.writeRestored('reply.txt', 'Leopold will call back.\n', true);
    expect(readFileSync(join(own, 'reply.txt'), 'utf8')).toBe('Bartholomew will call back.\n');
  });

  it('edit_restored refuses an oldText that cuts through a replaced detail', async () => {
    const t = tools();
    writeFileSync(join(root, 'cut.txt'), 'Please call Oluwaseun Okafor today.\n');
    const read = await t.readRedacted('cut.txt');
    const redacted = read.text.slice(read.text.indexOf('\n') + 1);
    const fakeName = /call (\S+)/.exec(redacted)![1];
    // All but the last letter always ends inside the fake, however short it is ("Amy").
    await expect(t.editRestored('cut.txt', fakeName.slice(0, -1), 'X')).rejects.toThrow(/inside a replaced detail/);
    expect(readFileSync(join(root, 'cut.txt'), 'utf8')).toBe('Please call Oluwaseun Okafor today.\n');
  });

  it("won't write the files that control protection, in any letter case", async () => {
    const t = tools();
    writeFileSync(join(root, '.mirage.json'), '{"protect":["*.csv"]}\n');
    mkdirSync(join(root, '.claude'), { recursive: true });
    writeFileSync(join(root, '.claude/settings.local.json'), '{}\n');
    for (const path of ['.mirage.json', '.claude/settings.local.json', 'sub/.mirage.json', '.Mirage.json']) {
      await expect(t.writeRestored(path, '{}', true), path).rejects.toThrow(/controls mirage's protection/);
    }
    await expect(t.editRestored('.mirage.json', '*.csv', 'x')).rejects.toThrow(/controls mirage's protection/);
    expect(readFileSync(join(root, '.mirage.json'), 'utf8')).toBe('{"protect":["*.csv"]}\n');
    expect(existsSync(join(root, 'sub/.mirage.json'))).toBe(false);
  });

  it('a symlink planted where the temporary file used to go catches nothing', async () => {
    const t = tools();
    const outside = join(tempDir('mirage-tools-leak-'), 'leak.txt');
    // The old temporary name was predictable: <file>.mirage-<pid>.tmp.
    symlinkSync(outside, join(root, `notes.txt.mirage-${process.pid}.tmp`));
    await t.writeRestored('notes.txt', 'hello\n', true);
    expect(existsSync(outside)).toBe(false);
    expect(readFileSync(join(root, 'notes.txt'), 'utf8')).toBe('hello\n');
    expect(statSync(join(root, 'notes.txt')).isFile()).toBe(true);
  });

  it('write_restored keeps an existing file\'s permissions', async () => {
    writeFileSync(join(root, 'mode.txt'), 'x', { mode: 0o600 });
    await tools().writeRestored('mode.txt', 'y', true);
    expect(statSync(join(root, 'mode.txt')).mode & 0o777).toBe(0o600);
  });
});

describe('paths and globs', () => {
  const { home } = useTempHome();
  it('refuses the mirage home even inside the project', () => {
    // The home itself is the project root here.
    expect(() => resolveSafe(home(), 'key')).toThrow(/mirage's own folder/);
    expect(() => resolveSafe(join(home(), '..'), 'x/../' + home().split('/').pop() + '/key')).toThrow(/mirage's own folder/);
  });

  it('matches globs like .gitignore', () => {
    const t: [string, string, boolean][] = [
      ['customers.csv', '*.csv', true],
      ['data/deep/a.csv', '*.csv', true],
      ['data/a.csv', 'data/**', true],
      ['data/x/y.txt', 'data/', true],
      ['data/x/y.txt', 'data', true],
      ['other/data/y.txt', '/data', false],
      ['other/data/y.txt', 'data', true],
      ['src/a.ts', 'data/**', false],
      ['exports/2026/q1.json', 'exports/**/*.json', true],
      ['exports/q1.json', 'exports/**/*.json', true],
      ['notes.md', '*.csv', false],
    ];
    for (const [path, glob, want] of t) expect(matchesGlob(path, glob), `${path} ~ ${glob}`).toBe(want);
  });

  it('finds the project root at the nearest .mirage.json or .git', () => {
    const r = tempDir('mirage-root-');
    mkdirSync(join(r, '.git'));
    mkdirSync(join(r, 'pkg/sub'), { recursive: true });
    expect(projectRoot(join(r, 'pkg/sub'))).toBe(r);
    writeFileSync(join(r, 'pkg/.mirage.json'), '{}');
    expect(projectRoot(join(r, 'pkg/sub'))).toBe(join(r, 'pkg'));
  });
});

describe('vault lock', () => {
  const { env } = useTempHome();

  it('takes over a lock whose holder is dead, and waits for a live one', async () => {
    const dir = tempDir('mirage-lock-');
    const file = join(dir, 'v.lock');
    writeFileSync(file, JSON.stringify({ pid: 999_999_9, token: 'dead' }));
    await withLockFile(file, async () => undefined, 2000);
    writeFileSync(file, JSON.stringify({ pid: process.pid, token: 'live' }));
    await expect(withLockFile(file, async () => undefined, 300)).rejects.toThrow(/busy/);
    // A live pid whose lock hasn't been renewed for 30 s counts as frozen.
    const old = new Date(Date.now() - 31_000);
    utimesSync(file, old, old);
    await withLockFile(file, async () => undefined, 2000);
  });

  it("never takes over a lock that's still being written, only an old unreadable one", async () => {
    const dir = tempDir('mirage-lock-');
    const file = join(dir, 'v.lock');
    writeFileSync(file, '');
    await expect(withLockFile(file, async () => undefined, 300)).rejects.toThrow(/busy/);
    const old = new Date(Date.now() - 31_000);
    utimesSync(file, old, old);
    await withLockFile(file, async () => undefined, 2000);
  });

  it('renews the lock while a long call runs', async () => {
    const dir = tempDir('mirage-lock-');
    const file = join(dir, 'v.lock');
    let renewed = false;
    await withLockFile(file, async () => {
      const t0 = statSync(file).mtimeMs;
      await new Promise((r) => setTimeout(r, LOCK_RENEW_MS + 700));
      renewed = statSync(file).mtimeMs > t0;
    });
    expect(renewed).toBe(true);
  }, 10_000);

  it('three processes writing one vault at once lose no entries', async () => {
    const script = join(tempDir('mirage-lock-script-'), 'writer.mts');
    const lock = join(import.meta.dirname, '..', 'src', 'lock.ts');
    writeFileSync(
      script,
      `import { withVault } from ${JSON.stringify(lock)};
const id = process.argv[2];
for (let i = 0; i < 15; i++) {
  await withVault('shared', async (v) => {
    v.add({ type: 'CUSTOM', original: 'real-' + id + '-' + i, fake: 'fake-' + id + '-' + i });
    await new Promise((r) => setTimeout(r, Math.random() * 15));
  });
}
`,
    );
    const tsx = join(import.meta.dirname, '..', 'node_modules', 'tsx', 'dist', 'loader.mjs');
    const run = (id: string) =>
      new Promise<void>((res, rej) => {
        const p = spawn(process.execPath, ['--import', tsx, script, id], { env: env(), stdio: ['ignore', 'ignore', 'pipe'] });
        let e = '';
        p.stderr.on('data', (d) => (e += d));
        p.on('exit', (code) => (code === 0 ? res() : rej(new Error(e))));
      });
    // Plus this process, through the in-process queue.
    const local = (async () => {
      for (let i = 0; i < 15; i++) await withVault('shared', async (v) => void v.add({ type: 'CUSTOM', original: `real-L-${i}`, fake: `fake-L-${i}` }));
    })();
    await Promise.all([run('A'), run('B'), run('C'), local]);
    const v = Vault.load('shared');
    expect(v.entries.length).toBe(60);
  }, 60_000);
});
