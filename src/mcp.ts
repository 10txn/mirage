import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod';
import { loadConfig, updateLocalConfigRaw } from './config.js';
import { tempName } from './files.js';
import { Mirage } from './engine.js';
import { protectionOn } from './ledger.js';
import { withVault } from './lock.js';
import { ignoresCase, isGuardedFile, isProtectedPath, projectRoot, projectVaultName, resolveSafe, type SafePath } from './project.js';
import { readProtectList } from './protect.js';
import type { ModelUse } from './types.js';
import type { Vault } from './vault.js';

export const MAX_FILE_BYTES = 5 * 1024 * 1024;

export interface McpOptions {
  /** Project root; default: found from the working directory. */
  root?: string;
  /** Vault name; default: the project vault. */
  vault?: string;
  /** false turns the name model off. */
  model?: boolean;
  version?: string;
}

export interface ToolText {
  text: string;
  isError?: boolean;
}

/** Read a file as UTF-8 text, refusing big, binary or badly encoded files. */
function readText(abs: string, shown: string): string {
  const size = statSync(abs).size;
  if (size > MAX_FILE_BYTES) throw new Error(`${shown} is too big (${Math.round(size / 1024 / 1024)} MB; the limit is 5 MB)`);
  const buf = readFileSync(abs);
  if (buf.includes(0)) throw new Error(`${shown} looks like a binary file`);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    throw new Error(`${shown} is not valid UTF-8 text`);
  }
}

/** Write via a temporary file and rename, keeping an existing file's permissions. */
function writeText(abs: string, text: string): void {
  const mode = existsSync(abs) ? statSync(abs).mode & 0o777 : undefined;
  mkdirSync(dirname(abs), { recursive: true });
  const tmp = tempName(abs);
  try {
    writeFileSync(tmp, text, { flag: 'wx', ...(mode === undefined ? {} : { mode }) });
    if (mode !== undefined) chmodSync(tmp, mode);
    renameSync(tmp, abs);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * Map positions in redacted text back to the original, from the redaction's replacement map.
 * Returns undefined when the map doesn't explain the two texts exactly. The returned function
 * gives undefined for a position strictly inside a replaced detail.
 */
export function rawOffsets(raw: string, redacted: string, map: Array<[number, number, number, number]>): ((pos: number) => number | undefined) | undefined {
  // Check the map: the text between replacements must be identical in both.
  let inPos = 0;
  let outPos = 0;
  for (const [is, ie, os, oe] of map) {
    if (is < inPos || os < outPos || is - inPos !== os - outPos) return undefined;
    if (raw.slice(inPos, is) !== redacted.slice(outPos, os)) return undefined;
    inPos = ie;
    outPos = oe;
  }
  if (raw.slice(inPos) !== redacted.slice(outPos)) return undefined;
  return (pos: number) => {
    let shift = 0;
    for (const [is, ie, os, oe] of map) {
      if (pos <= os) return pos - shift;
      if (pos < oe) return undefined;
      if (pos === oe) return ie;
      shift = oe - ie;
    }
    return pos - shift;
  };
}

function count(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? '' : 's'}`;
}

/** Tell the agent (and so the user) when names are only found by the rules. `off`: turned off on purpose. */
function modelNote(model: ModelUse, off = false): string {
  if (model.error) return ` (name model not used: ${model.error}; names may get through)`;
  if (!model.used && !off) return ' (name model not installed, so some names and places may get through; the user can run "mirage setup")';
  return '';
}

/**
 * The mirage tools, independent of the MCP transport so tests and the server share them.
 * Real values never appear in anything these return.
 */
export class MirageTools {
  readonly root: string;
  readonly vaultName: string;
  private readonly model?: boolean;

  constructor(options: McpOptions = {}) {
    this.root = options.root ?? projectRoot();
    this.vaultName = options.vault ?? projectVaultName(this.root);
    this.model = options.model;
  }

  /** The name model is turned off on purpose (--no-model or "model": false). */
  private modelOff(): boolean {
    return this.model === false || loadConfig(this.root).model === false;
  }

  /** `fromDisk`: the text is a file's real content, so nothing in it is one of mirage's fakes. */
  /** fromDisk: real data from a file. Otherwise the text is the agent's, which may hold fakes it was shown. */
  private engine(vault: Vault, fromDisk = false): Mirage {
    return new Mirage({
      vault,
      config: loadConfig(this.root),
      model: this.model === false ? false : undefined,
      sourceIsOriginal: fromDisk,
      keepFakes: !fromDisk,
    });
  }

  /** Redact a whole file with the project vault. */
  private async redactFile(vault: Vault, abs: string, shown: string) {
    const raw = readText(abs, shown);
    const engine = this.engine(vault, true);
    const r = await engine.redactAsync(raw);
    return { raw, engine, redacted: r.text, replaced: r.replacements.length, model: r.model };
  }

  async readRedacted(path: string, startLine?: number, endLine?: number): Promise<ToolText> {
    const p = resolveSafe(this.root, path);
    if (!p.exists) throw new Error(`${p.rel} does not exist`);
    return withVault(this.vaultName, async (vault) => {
      const { redacted, replaced, model } = await this.redactFile(vault, p.abs, p.rel);
      let text = redacted;
      let range = '';
      if (startLine !== undefined || endLine !== undefined) {
        const lines = redacted.split('\n');
        const from = Math.max(1, startLine ?? 1);
        const to = Math.min(lines.length, endLine ?? lines.length);
        if (from > to) throw new Error(`line range ${from}-${to} is empty (the file has ${lines.length} lines)`);
        text = lines.slice(from - 1, to).join('\n');
        range = `, lines ${from}-${to} of ${lines.length}`;
      }
      const header = `[mirage: ${count(replaced, 'detail')} replaced in ${p.rel}${range}, vault ${this.vaultName}${modelNote(model, this.modelOff())}]`;
      return { text: `${header}\n${text}` };
    });
  }

  async scanFile(path: string): Promise<ToolText> {
    const p = resolveSafe(this.root, path);
    if (!p.exists) throw new Error(`${p.rel} does not exist`);
    const raw = readText(p.abs, p.rel);
    return withVault(this.vaultName, async (vault) => {
      const { spans, model } = await this.engine(vault, true).scanAsync(raw);
      const byType = new Map<string, number>();
      for (const s of spans) byType.set(s.type, (byType.get(s.type) ?? 0) + 1);
      if (byType.size === 0) return { text: `${p.rel}: nothing sensitive found${modelNote(model, this.modelOff())}` };
      const parts = [...byType].sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t}: ${n}`);
      return { text: `${p.rel}: ${parts.join(', ')}${modelNote(model, this.modelOff())}` };
    });
  }

  async redactText(text: string): Promise<ToolText> {
    return withVault(this.vaultName, async (vault) => {
      const r = await this.engine(vault).redactAsync(text);
      return { text: `[mirage: ${count(r.replacements.length, 'detail')} replaced${modelNote(r.model, this.modelOff())}]\n${r.text}` };
    });
  }

  /** Note a file mirage wrote real details into, when protection is on. Returns a sentence for the result. */
  private rememberWritten(rel: string): string {
    if (!protectionOn(this.root)) return '';
    const list = readProtectList(this.root);
    if (isProtectedPath(rel, list.globs, list.written, ignoresCase(this.root))) return '';
    updateLocalConfigRaw(this.root, (raw) => {
      const cur = Array.isArray(raw.protectWritten) ? (raw.protectWritten as string[]) : [];
      raw.protectWritten = [...new Set([...cur, rel])].sort();
    });
    return ' It now holds real details, so it was added to the protected files.';
  }

  /**
   * Restore text the agent wrote for a file. Refuses when the text contains a fake that is also
   * ordinary text in the file's current content: mirage can't tell which one the agent means.
   */
  private restoreFor(engine: Mirage, text: string, current: string | undefined, shown: string) {
    const r = engine.restore(text);
    if (current !== undefined) {
      const ambiguous = new Set(engine.restore(current).replacements.map((x) => x.fake.toLowerCase()));
      const hit = r.replacements.find((x) => ambiguous.has(x.fake.toLowerCase()));
      if (hit) {
        throw new Error(
          `the text contains "${hit.fake}", which is one of mirage's fakes but also ordinary text in ${shown}, so mirage can't tell which you mean. Nothing was changed; reword that part or ask the user.`,
        );
      }
    }
    return r;
  }

  /** A file mirage may write real details into: never one that controls protection. */
  private writable(path: string): SafePath {
    const p = resolveSafe(this.root, path);
    if (isGuardedFile(this.root, p.abs)) {
      throw new Error(`${p.rel} controls mirage's protection, so mirage's tools won't write it. Ask the user to make this change.`);
    }
    return p;
  }

  async writeRestored(path: string, text: string, overwrite = false): Promise<ToolText> {
    const p = this.writable(path);
    if (p.exists && !overwrite) throw new Error(`${p.rel} already exists. Pass overwrite: true to replace it, or use edit_restored.`);
    return withVault(this.vaultName, async (vault) => {
      const current = p.exists ? readText(p.abs, p.rel) : undefined;
      const r = this.restoreFor(this.engine(vault), text, current, p.rel);
      writeText(p.abs, r.text);
      return { text: `Wrote ${p.rel} (${count(r.replacements.length, 'detail')} restored).${this.rememberWritten(p.rel)}` };
    });
  }

  async editRestored(path: string, oldText: string, newText: string): Promise<ToolText> {
    const p = this.writable(path);
    if (!p.exists) throw new Error(`${p.rel} does not exist`);
    if (!oldText) throw new Error('oldText is empty');
    return withVault(this.vaultName, async (vault) => {
      const raw = readText(p.abs, p.rel);
      const engine = this.engine(vault, true);
      const { text: redacted, map } = await engine.redactMappedAsync(raw);
      const toRaw = rawOffsets(raw, redacted, map);
      if (!toRaw) throw new Error(`can't map ${p.rel} back to its original text. Nothing was changed.`);
      const at = redacted.indexOf(oldText);
      if (at < 0) throw new Error(`oldText was not found in ${p.rel} (match it against the text read_redacted returns)`);
      if (redacted.indexOf(oldText, at + 1) >= 0) throw new Error(`oldText appears more than once in ${p.rel}; include more surrounding text`);
      const start = toRaw(at);
      const end = toRaw(at + oldText.length);
      if (start === undefined || end === undefined) {
        throw new Error(`oldText starts or ends inside a replaced detail in ${p.rel}; include the whole word. Nothing was changed.`);
      }
      // Everything outside the edit is copied from the original bytes; only the new text is restored.
      const mid = this.restoreFor(this.engine(vault), newText, raw, p.rel);
      writeText(p.abs, raw.slice(0, start) + mid.text + raw.slice(end));
      return { text: `Edited ${p.rel} (${count(mid.replacements.length, 'detail')} restored).${this.rememberWritten(p.rel)}` };
    });
  }
}

const INSTRUCTIONS = `mirage swaps personal details (names, emails, phone numbers, addresses, IDs, keys) for realistic fakes, locally.
Read files that may hold personal details with read_redacted instead of your own file tools: you only ever see fakes.
To change such a file, use edit_restored (oldText/newText use the fakes you saw) or write_restored: mirage puts the real details back on disk.
Never try to see the real values. Text already in the conversation has already been sent, so redacting it later doesn't help.`;

/** Build the MCP server with mirage's tools. */
export function createServer(tools: MirageTools, version = '0.0.0'): McpServer {
  const server = new McpServer({ name: 'mirage', version }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
  const wrap = async (fn: () => Promise<ToolText>) => {
    try {
      const r = await fn();
      return { content: [{ type: 'text' as const, text: r.text }], isError: r.isError };
    } catch (e) {
      return { content: [{ type: 'text' as const, text: `mirage: ${(e as Error).message}` }], isError: true };
    }
  };
  server.registerTool(
    'read_redacted',
    {
      title: 'Read a file with personal details replaced',
      description:
        'Read a text file in the project with personal details swapped for consistent fakes. Use this instead of your own read tool for any file that may hold personal data. Optional 1-based inclusive line range.',
      inputSchema: z.object({
        path: z.string().describe('File path, relative to the project root'),
        startLine: z.number().int().min(1).optional(),
        endLine: z.number().int().min(1).optional(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ path, startLine, endLine }) => wrap(() => tools.readRedacted(path, startLine, endLine)),
  );
  server.registerTool(
    'scan_file',
    {
      title: 'Count personal details in a file',
      description: 'Report how many personal details of each type a file holds. Never returns the values.',
      inputSchema: z.object({ path: z.string() }),
      annotations: { readOnlyHint: true },
    },
    async ({ path }) => wrap(() => tools.scanFile(path)),
  );
  server.registerTool(
    'redact_text',
    {
      title: 'Redact text',
      description:
        'Swap personal details in text for fakes. Only useful for text that is not yet in the conversation (text already in the conversation has already been sent). Prefer read_redacted for files.',
      inputSchema: z.object({ text: z.string() }),
    },
    async ({ text }) => wrap(() => tools.redactText(text)),
  );
  server.registerTool(
    'write_restored',
    {
      title: 'Write a file with real details restored',
      description:
        'Write text to a file, swapping the fakes you have seen back to the real details on disk. Returns only a summary, never the restored text. Refuses to replace an existing file unless overwrite is true.',
      inputSchema: z.object({ path: z.string(), text: z.string(), overwrite: z.boolean().optional() }),
      annotations: { destructiveHint: true },
    },
    async ({ path, text, overwrite }) => wrap(() => tools.writeRestored(path, text, overwrite ?? false)),
  );
  server.registerTool(
    'edit_restored',
    {
      title: 'Edit a file that holds real details',
      description:
        'Replace oldText with newText in a file, where both are written with the fakes read_redacted showed you. oldText must appear exactly once. The rest of the file is left byte for byte as it was, and the real details are restored on disk.',
      inputSchema: z.object({ path: z.string(), oldText: z.string(), newText: z.string() }),
      annotations: { destructiveHint: true },
    },
    async ({ path, oldText, newText }) => wrap(() => tools.editRestored(path, oldText, newText)),
  );
  return server;
}

/** `mirage mcp`: serve the tools over stdio until the client goes away. */
export function serve(options: McpOptions = {}): void {
  const tools = new MirageTools(options);
  serveStdio(() => createServer(tools, options.version));
}
