import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { writeFileAtomically } from './atomic-file.js';
import { type Work, type WorkKind, workKey } from './release-name.js';

// Step 6.9: posters and clean titles for the Search page's groups (Decision
// #50). TMDB answers for films and shows once the owner has given stream a
// key; TVmaze answers for shows without one. Only the cleaned title and
// year are sent, never the release name. Answers are kept in
// DOWNLOAD_DIR/.posters, and the server fetches each image once and serves
// it itself, so the page never talks to TMDB or TVmaze.

export const POSTERS_DIR = '.posters';
const LOOKUPS_FILE = 'lookups.json';
const KEY_FILE = 'tmdb-key';
const IMAGES_DIR = 'images';

export const TMDB_API = 'https://api.themoviedb.org/3';
export const TMDB_IMAGES = 'https://image.tmdb.org/t/p/w342';
export const TVMAZE_API = 'https://api.tvmaze.com';
// Hosts images are fetched from; any other URL in an answer is ignored.
const IMAGE_HOSTS = new Set(['image.tmdb.org', 'static.tvmaze.com']);
// TMDB's own words, which its terms ask to be shown with its logo or name.
export const TMDB_CREDIT =
  'This product uses the TMDB API but is not endorsed or certified by TMDB.';
const USER_AGENT = 'stream/0.1 (self-hosted torrent streamer)';

// A found poster is kept this long, a miss a day, so a show added to the
// database later is found the next day.
export const FOUND_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MISSED_TTL_MS = 24 * 60 * 60 * 1000;
// Each lookup or image gets this long.
export const LOOKUP_TIMEOUT_MS = 8000;
// At most this many asked at once: TVmaze allows 20 calls in 10 seconds.
export const MAX_AT_ONCE = 4;
export const MAX_KEPT_LOOKUPS = 5000;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

export type PosterSource = 'TMDB' | 'TVmaze';
export type PosterQuery = Pick<Work, 'kind' | 'title' | 'year'>;

// What a database found: its own title and year, and the image's address.
export interface Found {
  title: string;
  year: number | null;
  imageUrl: string | null;
}

// What GET /api/search/poster answers for one group.
export interface Poster {
  title: string;
  year: number | null;
  // stream's own address for the image, or null when the database has none.
  image: string | null;
  from: PosterSource;
}

export interface PosterAnswer {
  poster: Poster | null;
  // Why there is none, when it isn't just "not found": posters off, a film
  // with no TMDB key, or the database not answering.
  reason: string | null;
  // Posters are off in Settings: the page shows no picture boxes.
  off: boolean;
}

// What the Settings page shows, never the key itself.
export interface PostersStatus {
  on: boolean;
  // 'saved' when typed into Settings, 'env' when from TMDB_KEY.
  key: 'saved' | 'env' | null;
  credit: string;
}

export class KeyRefused extends Error {}

export interface PosterProvider {
  name: PosterSource;
  kinds: readonly WorkKind[];
  find(query: PosterQuery, signal: AbortSignal): Promise<Found | null>;
}

type Fetch = typeof fetch;

function yearOf(date: unknown): number | null {
  if (typeof date !== 'string') return null;
  const year = Number(date.slice(0, 4));
  return /^\d{4}/.test(date) && year > 1800 ? year : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

// A v4 "API Read Access Token" goes in a Bearer header; a v3 "API Key"
// in the query. TMDB's v3 API takes either.
export function tmdbBearer(key: string): boolean {
  return key.startsWith('eyJ') && key.includes('.');
}

// Letters, digits, '.', '-' and '_', as both kinds of key are.
export const KEY_PATTERN = /^[A-Za-z0-9._-]{16,1024}$/;

async function getJson(
  fetchImpl: Fetch,
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<unknown> {
  const res = await fetchImpl(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
      ...headers,
    },
    signal,
  });
  if (res.status === 404) return null;
  if (res.status === 401) throw new KeyRefused('TMDB refused the key');
  if (!res.ok) throw new Error(`answered ${res.status}`);
  return res.json();
}

function tmdbRequest(
  key: string,
  path: string,
): {
  url: URL;
  headers: Record<string, string>;
} {
  const url = new URL(`${TMDB_API}${path}`);
  if (tmdbBearer(key)) {
    return { url, headers: { Authorization: `Bearer ${key}` } };
  }
  url.searchParams.set('api_key', key);
  return { url, headers: {} };
}

interface TmdbItem {
  title?: unknown;
  name?: unknown;
  release_date?: unknown;
  first_air_date?: unknown;
  poster_path?: unknown;
}

// TMDB's /search/movie or /search/tv; the first answer is its best match.
// With a year, one with no match asks again without it, as a release's
// year is sometimes a year out.
export function tmdbProvider({
  key,
  fetch: fetchImpl = fetch,
}: {
  key: () => string | null;
  fetch?: Fetch;
}): PosterProvider {
  async function ask(
    query: PosterQuery,
    year: number | null,
    signal: AbortSignal,
  ): Promise<TmdbItem | null> {
    const current = key();
    if (!current) throw new Error('has no key');
    const film = query.kind === 'film';
    const { url, headers } = tmdbRequest(
      current,
      film ? '/search/movie' : '/search/tv',
    );
    url.searchParams.set('query', query.title);
    url.searchParams.set('include_adult', 'false');
    if (year !== null) {
      url.searchParams.set(film ? 'year' : 'first_air_date_year', String(year));
    }
    const body = (await getJson(fetchImpl, url, headers, signal)) as {
      results?: unknown;
    } | null;
    const results = Array.isArray(body?.results) ? body.results : [];
    return (results[0] as TmdbItem | undefined) ?? null;
  }
  return {
    name: 'TMDB',
    kinds: ['film', 'show'],
    async find(query, signal) {
      let item = await ask(query, query.year, signal);
      if (!item && query.year !== null) item = await ask(query, null, signal);
      if (!item) return null;
      const title = text(item.title) ?? text(item.name);
      if (!title) return null;
      const poster = text(item.poster_path);
      return {
        title,
        year: yearOf(item.release_date ?? item.first_air_date),
        imageUrl:
          poster && /^\/[A-Za-z0-9_-]+\.(?:jpg|png)$/.test(poster)
            ? `${TMDB_IMAGES}${poster}`
            : null,
      };
    },
  };
}

interface TvmazeHit {
  show?: {
    name?: unknown;
    premiered?: unknown;
    image?: { medium?: unknown; original?: unknown } | null;
  };
}

// TVmaze's /search/shows: best match first; with a year, the first that
// premiered that year.
export function tvmazeProvider({
  fetch: fetchImpl = fetch,
}: {
  fetch?: Fetch;
} = {}): PosterProvider {
  return {
    name: 'TVmaze',
    kinds: ['show'],
    async find(query, signal) {
      const url = new URL(`${TVMAZE_API}/search/shows`);
      url.searchParams.set('q', query.title);
      const body = await getJson(fetchImpl, url, {}, signal);
      const hits = (Array.isArray(body) ? body : []) as TvmazeHit[];
      const shows = hits.map((hit) => hit.show).filter((show) => !!show);
      const show =
        (query.year !== null &&
          shows.find((item) => yearOf(item.premiered) === query.year)) ||
        shows[0];
      const title = text(show?.name);
      if (!show || !title) return null;
      const image = text(show.image?.medium) ?? text(show.image?.original);
      return { title, year: yearOf(show.premiered), imageUrl: image };
    },
  };
}

interface Kept {
  at: number;
  found: Found | null;
}

// An image's id: the same address always gets the same id and file.
export function imageId(url: string): string {
  return createHash('sha1').update(url).digest('hex').slice(0, 24);
}

function allowedImage(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && IMAGE_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

const IMAGE_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export interface PosterImage {
  path: string;
  type: string;
}

export interface PostersOptions {
  // DOWNLOAD_DIR/.posters.
  dir: string;
  // Whether posters are on (the postersOn setting).
  on: () => boolean;
  // TMDB_KEY, used when no key was typed into Settings.
  envKey?: string;
  fetch?: Fetch;
  now?: () => number;
  // Tests pass their own; by default TMDB with the key and TVmaze.
  providers?: (key: () => string | null) => readonly PosterProvider[];
}

// Runs at most MAX_AT_ONCE tasks; the rest wait their turn.
class Queue {
  #running = 0;
  readonly #waiting: (() => void)[] = [];

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.#running >= MAX_AT_ONCE) {
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    }
    this.#running++;
    try {
      return await task();
    } finally {
      this.#running--;
      this.#waiting.shift()?.();
    }
  }
}

export class Posters {
  readonly dir: string;
  readonly #on: () => boolean;
  readonly #envKey: string | null;
  readonly #fetch: Fetch;
  readonly #now: () => number;
  readonly #providers: readonly PosterProvider[];
  readonly #kept = new Map<string, Kept>();
  // Image ids to the address they came from, for GET /api/posters/images.
  readonly #images = new Map<string, string>();
  readonly #asking = new Map<string, Promise<PosterAnswer>>();
  readonly #queue = new Queue();
  #savedKey: string | null = null;
  #saving: Promise<void> = Promise.resolve();

  constructor({
    dir,
    on,
    envKey,
    fetch: fetchImpl = fetch,
    now = Date.now,
    providers,
  }: PostersOptions) {
    this.dir = resolve(dir);
    this.#on = on;
    this.#envKey = envKey?.trim() ? envKey.trim() : null;
    this.#fetch = fetchImpl;
    this.#now = now;
    const key = () => this.key();
    this.#providers = providers
      ? providers(key)
      : [
          tmdbProvider({ key, fetch: fetchImpl }),
          tvmazeProvider({ fetch: fetchImpl }),
        ];
  }

  // The key typed into Settings, else TMDB_KEY.
  key(): string | null {
    return this.#savedKey ?? this.#envKey;
  }

  status(): PostersStatus {
    return {
      on: this.#on(),
      key: this.#savedKey ? 'saved' : this.#envKey ? 'env' : null,
      credit: TMDB_CREDIT,
    };
  }

  // Reads the saved key and the answers kept from before. Missing files
  // are normal; an unreadable lookups file starts empty.
  async load(): Promise<void> {
    try {
      const key = (await readFile(join(this.dir, KEY_FILE), 'utf8')).trim();
      this.#savedKey = KEY_PATTERN.test(key) ? key : null;
    } catch {
      this.#savedKey = null;
    }
    let saved: unknown;
    try {
      saved = JSON.parse(await readFile(join(this.dir, LOOKUPS_FILE), 'utf8'));
    } catch {
      return;
    }
    if (typeof saved !== 'object' || saved === null) return;
    for (const [key, value] of Object.entries(saved)) {
      const kept = value as Kept;
      if (typeof kept?.at !== 'number' || !('found' in kept)) continue;
      if (!this.#fresh(kept)) continue;
      this.#keep(key, kept);
    }
  }

  // Checks the key with TMDB, then saves it, readable only by this user.
  async setKey(key: string, signal?: AbortSignal): Promise<void> {
    const value = key.trim();
    if (!KEY_PATTERN.test(value)) {
      throw new KeyRefused(
        'That doesn’t look like a TMDB key. Copy the API Read Access Token from themoviedb.org/settings/api',
      );
    }
    const { url, headers } = tmdbRequest(value, '/authentication');
    const res = await this.#fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
        ...headers,
      },
      signal: signal ?? AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    if (res.status === 401) {
      throw new KeyRefused('TMDB didn’t accept this key');
    }
    if (!res.ok) throw new Error(`TMDB answered ${res.status}`);
    await mkdir(this.dir, { recursive: true });
    const path = join(this.dir, KEY_FILE);
    await writeFileAtomically(path, `${value}\n`);
    await chmod(path, 0o600);
    this.#savedKey = value;
    this.#forgetTmdb();
  }

  async removeKey(): Promise<void> {
    await rm(join(this.dir, KEY_FILE), { force: true });
    this.#savedKey = null;
    this.#forgetTmdb();
  }

  // Which database answers for this kind now: TMDB with a key, else
  // TVmaze for shows.
  provider(kind: WorkKind): PosterProvider | null {
    return (
      this.#providers.find(
        (provider) =>
          provider.kinds.includes(kind) &&
          (provider.name !== 'TMDB' || this.key() !== null),
      ) ?? null
    );
  }

  async find(query: PosterQuery): Promise<PosterAnswer> {
    if (!this.#on())
      return { poster: null, reason: 'Posters are off', off: true };
    const provider = this.provider(query.kind);
    if (!provider) {
      return {
        poster: null,
        reason: 'Film posters need a TMDB key in Settings',
        off: false,
      };
    }
    const key = `${provider.name}:${workKey(query)}`;
    const kept = this.#kept.get(key);
    if (kept && this.#fresh(kept)) return this.#answer(provider, kept.found);
    const asking = this.#asking.get(key);
    if (asking) return asking;
    const answer = this.#queue
      .run(() => provider.find(query, AbortSignal.timeout(LOOKUP_TIMEOUT_MS)))
      .then((found) => {
        this.#keep(key, { at: this.#now(), found });
        this.#save();
        return this.#answer(provider, found);
      })
      .catch((err: unknown) => ({
        poster: null,
        reason:
          err instanceof KeyRefused
            ? 'TMDB refused the key. Check it in Settings'
            : `${provider.name} didn’t answer`,
        off: false,
      }))
      .finally(() => this.#asking.delete(key));
    this.#asking.set(key, answer);
    return answer;
  }

  // The image for an id from an answer, fetched once and kept on disk.
  // Null when the id is unknown or the image can't be had.
  async image(id: string): Promise<PosterImage | null> {
    const url = this.#images.get(id);
    if (!url || !allowedImage(url)) return null;
    for (const [type, ext] of Object.entries(IMAGE_TYPES)) {
      const path = join(this.dir, IMAGES_DIR, `${id}.${ext}`);
      try {
        if ((await stat(path)).isFile()) return { path, type };
      } catch {
        // Not this type, or not fetched yet.
      }
    }
    return this.#queue.run(async () => {
      try {
        const res = await this.#fetch(url, {
          headers: { 'User-Agent': USER_AGENT },
          redirect: 'error',
          signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
        });
        const type = (res.headers.get('content-type') ?? '').split(';')[0];
        const ext = IMAGE_TYPES[type.trim()];
        if (!res.ok || !ext) return null;
        const length = Number(res.headers.get('content-length') ?? 0);
        if (length > MAX_IMAGE_BYTES) return null;
        const body = new Uint8Array(await res.arrayBuffer());
        if (body.byteLength > MAX_IMAGE_BYTES) return null;
        const path = join(this.dir, IMAGES_DIR, `${id}.${ext}`);
        await writeFileAtomically(path, body);
        return { path, type: type.trim() };
      } catch {
        return null;
      }
    });
  }

  // Resolves once every save started so far has finished.
  flush(): Promise<void> {
    return this.#saving;
  }

  #fresh(kept: Kept): boolean {
    const ttl = kept.found ? FOUND_TTL_MS : MISSED_TTL_MS;
    return this.#now() - kept.at < ttl;
  }

  #keep(key: string, kept: Kept): void {
    this.#kept.delete(key);
    this.#kept.set(key, kept);
    const url = kept.found?.imageUrl;
    if (url && allowedImage(url)) this.#images.set(imageId(url), url);
    while (this.#kept.size > MAX_KEPT_LOOKUPS) {
      this.#kept.delete(this.#kept.keys().next().value as string);
    }
  }

  // A new or removed key: TMDB's misses and TVmaze's answers no longer
  // say what TMDB would find.
  #forgetTmdb(): void {
    for (const [key, kept] of this.#kept) {
      if (key.startsWith('TMDB:') && !kept.found) this.#kept.delete(key);
    }
  }

  #answer(provider: PosterProvider, found: Found | null): PosterAnswer {
    if (!found) return { poster: null, reason: null, off: false };
    const url = found.imageUrl;
    return {
      poster: {
        title: found.title,
        year: found.year,
        image:
          url && allowedImage(url)
            ? `/api/posters/images/${imageId(url)}`
            : null,
        from: provider.name,
      },
      reason: null,
      off: false,
    };
  }

  #save(): void {
    const text = `${JSON.stringify(Object.fromEntries(this.#kept))}\n`;
    this.#saving = this.#saving
      .then(() => writeFileAtomically(join(this.dir, LOOKUPS_FILE), text))
      .catch((err) => {
        console.error('saving poster lookups failed:', err);
      });
  }
}
