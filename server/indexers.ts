import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeFileAtomically } from './atomic-file.js';
import {
  IndexerRefused,
  type Prowlarr,
  type ProwlarrIndexer,
} from './prowlarr.js';

// Step 6.4 (Decisions #44, #48): the sites Prowlarr searches, ticked in
// stream's Settings. Only public torrent sites are listed, as they need no
// login. Ticking one adds it through Prowlarr's per-indexer schema, which
// tests the site first; unticking deletes it. Sites behind Cloudflare fail
// that test and are shown as not supported, since stream runs no solver.

// What the last test of a site found, kept in DOWNLOAD_DIR/.prowlarr so a
// site that failed still says so after a restart.
export const CHECKS_FILE = 'indexer-checks.json';

// Prowlarr's own Internet Archive definition times out and reports a fake
// 1 seeder (6.0 trial), so stream's own source (6.1a) is used instead.
const LEFT_OUT = new Set(['internetarchive']);

// Prowlarr's schema barely changes while it runs; its definitions update
// on their own about daily.
const SCHEMA_TTL_MS = 6 * 60 * 60 * 1000;
// Prowlarr gives up on a site after 100 s.
export const ADD_TIMEOUT_MS = 110_000;

export interface IndexerCheck {
  ok: boolean;
  // Why it failed, in Prowlarr's words, or null.
  message: string | null;
  // ISO time of the test.
  at: string;
}

export interface IndexerRow {
  // Prowlarr's definition name, e.g. "torrentscsv"; the key in the API.
  name: string;
  // Shown on the page, e.g. "TorrentsCSV".
  title: string;
  description: string;
  // e.g. "en-US".
  language: string | null;
  on: boolean;
  // Being added, removed or tested now.
  busy: boolean;
  // False while its last test said the site is behind Cloudflare.
  supported: boolean;
  check: IndexerCheck | null;
}

export interface IndexersInfo {
  // Whether Prowlarr is running, so sites can be listed and ticked.
  available: boolean;
  // Why not, in the Search page's words; empty while available.
  reason: string;
  indexers: IndexerRow[];
}

export class IndexersUnavailable extends Error {}
export class UnknownIndexer extends Error {}

export interface IndexersOptions {
  // DOWNLOAD_DIR/.prowlarr.
  dir: string;
  // The running Prowlarr, or null.
  prowlarr: () => Prowlarr | null;
  reason: () => string;
  now?: () => number;
  addTimeoutMs?: number;
}

export function behindCloudflare(message: string | null): boolean {
  return message !== null && /cloudflare|flaresolverr/i.test(message);
}

// The sites to list: public torrent sites with an address of their own.
// Generic feeds such as "Torrent RSS Feed" need an address typed in, which
// stream never takes (Decision #45).
type Listable = ProwlarrIndexer & { definitionName: string };

export function listable(schema: ProwlarrIndexer): schema is Listable {
  return (
    typeof schema.definitionName === 'string' &&
    schema.privacy === 'public' &&
    schema.protocol === 'torrent' &&
    Array.isArray(schema.indexerUrls) &&
    schema.indexerUrls.length > 0 &&
    !LEFT_OUT.has(schema.definitionName.toLowerCase())
  );
}

// Ticked first, then the ones not known to fail, then by name.
function order(a: IndexerRow, b: IndexerRow): number {
  if (a.on !== b.on) return a.on ? -1 : 1;
  if (a.supported !== b.supported) return a.supported ? -1 : 1;
  return a.title.localeCompare(b.title, 'en', { sensitivity: 'base' });
}

export class Indexers {
  readonly #path: string;
  readonly #prowlarr: () => Prowlarr | null;
  readonly #reason: () => string;
  readonly #now: () => number;
  readonly #addTimeoutMs: number;
  #checks: Record<string, IndexerCheck> | null = null;
  #schemas: {
    client: Prowlarr;
    at: number;
    list: Promise<Listable[]>;
  } | null = null;
  readonly #busy = new Map<string, Promise<IndexerRow>>();
  #saving: Promise<void> = Promise.resolve();

  constructor({
    dir,
    prowlarr,
    reason,
    now = Date.now,
    addTimeoutMs = ADD_TIMEOUT_MS,
  }: IndexersOptions) {
    this.#path = join(dir, CHECKS_FILE);
    this.#prowlarr = prowlarr;
    this.#reason = reason;
    this.#now = now;
    this.#addTimeoutMs = addTimeoutMs;
  }

  async list(): Promise<IndexersInfo> {
    const client = this.#prowlarr();
    if (!client)
      return { available: false, reason: this.#reason(), indexers: [] };
    const [schemas, added, checks] = await Promise.all([
      this.#schemaList(client),
      client.indexers(),
      this.#loadChecks(),
    ]);
    const on = new Set(
      added
        .filter((indexer) => indexer.enable !== false)
        .map((indexer) => indexer.definitionName),
    );
    const indexers = schemas.map((schema) =>
      this.#row(schema, on.has(schema.definitionName), checks),
    );
    return { available: true, reason: '', indexers: indexers.sort(order) };
  }

  // Ticks or unticks a site. A site Prowlarr refuses stays unticked, with
  // the reason in its check.
  setOn(name: string, on: boolean): Promise<IndexerRow> {
    const running = this.#busy.get(name);
    if (running) return running;
    const change = this.#change(name, on).finally(() => {
      this.#busy.delete(name);
    });
    this.#busy.set(name, change);
    return change;
  }

  // Tests every ticked site again.
  async checkAll(): Promise<IndexersInfo> {
    const client = this.#client();
    const [results, added] = await Promise.all([
      client.testIndexers(AbortSignal.timeout(this.#addTimeoutMs)),
      client.indexers(),
    ]);
    const checks = await this.#loadChecks();
    for (const indexer of added) {
      if (typeof indexer.id !== 'number' || !results.has(indexer.id)) continue;
      const message = results.get(indexer.id) ?? null;
      checks[indexer.definitionName as string] = this.#check(message);
    }
    await this.#saveChecks();
    return this.list();
  }

  // After Prowlarr's folder is removed, nothing found earlier applies.
  forget(): void {
    this.#checks = {};
    this.#schemas = null;
  }

  async #change(name: string, on: boolean): Promise<IndexerRow> {
    const client = this.#client();
    const schema = (await this.#schemaList(client)).find(
      (item) => item.definitionName === name,
    );
    if (!schema) throw new UnknownIndexer(`No public site called ${name}`);
    const added = (await client.indexers()).filter(
      (indexer) => indexer.definitionName === name,
    );
    const checks = await this.#loadChecks();
    if (on && added.length > 0) return this.#row(schema, true, checks);
    if (!on) {
      for (const indexer of added) {
        if (typeof indexer.id === 'number') {
          await client.deleteIndexer(indexer.id);
        }
      }
      return this.#row(schema, false, checks);
    }
    let message: string | null = null;
    try {
      await client.addIndexer(schema, AbortSignal.timeout(this.#addTimeoutMs));
    } catch (err) {
      if (err instanceof IndexerRefused) message = err.message;
      else if (err instanceof DOMException && err.name === 'TimeoutError') {
        message = 'The site didn’t answer in time';
      } else throw err;
    }
    checks[name] = this.#check(message);
    await this.#saveChecks();
    return this.#row(schema, message === null, checks);
  }

  #client(): Prowlarr {
    const client = this.#prowlarr();
    if (!client) throw new IndexersUnavailable(this.#reason());
    return client;
  }

  #check(message: string | null): IndexerCheck {
    return {
      ok: message === null,
      message,
      at: new Date(this.#now()).toISOString(),
    };
  }

  #row(
    schema: Listable,
    on: boolean,
    checks: Record<string, IndexerCheck>,
  ): IndexerRow {
    const name = schema.definitionName;
    const check = checks[name] ?? null;
    return {
      name,
      title: typeof schema.name === 'string' ? schema.name : name,
      description:
        typeof schema.description === 'string' ? schema.description : '',
      language: typeof schema.language === 'string' ? schema.language : null,
      on,
      busy: this.#busy.has(name),
      supported: !(check && !check.ok && behindCloudflare(check.message)),
      check,
    };
  }

  #schemaList(client: Prowlarr): Promise<Listable[]> {
    const cached = this.#schemas;
    if (
      cached &&
      cached.client === client &&
      this.#now() - cached.at <= SCHEMA_TTL_MS
    ) {
      return cached.list;
    }
    const list = client.indexerSchemas().then((all) => all.filter(listable));
    // A failed fetch is tried again next time.
    list.catch(() => {
      if (this.#schemas?.list === list) this.#schemas = null;
    });
    this.#schemas = { client, at: this.#now(), list };
    return list;
  }

  async #loadChecks(): Promise<Record<string, IndexerCheck>> {
    if (this.#checks) return this.#checks;
    let checks: Record<string, IndexerCheck> = {};
    try {
      const parsed = JSON.parse(await readFile(this.#path, 'utf8')) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        checks = Object.fromEntries(
          Object.entries(parsed).filter(([, check]) => isCheck(check)),
        ) as Record<string, IndexerCheck>;
      }
    } catch {
      // Missing or unreadable: nothing tested yet.
    }
    this.#checks ??= checks;
    return this.#checks;
  }

  #saveChecks(): Promise<void> {
    const text = `${JSON.stringify(this.#checks ?? {}, null, 2)}\n`;
    this.#saving = this.#saving
      .then(() => writeFileAtomically(this.#path, text))
      .catch((err) => {
        console.error('saving indexer checks failed:', err);
      });
    return this.#saving;
  }
}

function isCheck(value: unknown): value is IndexerCheck {
  if (!value || typeof value !== 'object') return false;
  const check = value as Record<string, unknown>;
  return (
    typeof check.ok === 'boolean' &&
    (check.message === null || typeof check.message === 'string') &&
    typeof check.at === 'string'
  );
}
