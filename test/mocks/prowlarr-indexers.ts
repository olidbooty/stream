import type { ProwlarrIndexer } from '../../server/prowlarr.js';

// A stand-in for Prowlarr's indexer API (step 6.4): /api/v1/indexer/schema,
// /api/v1/indexer (GET, POST, DELETE), /api/v1/indexer/testall and
// /api/v1/appprofile. The shapes follow Prowlarr's IndexerResource and
// ProviderControllerBase (develop branch, read 28 Dec 26); none of this was
// recorded from a real Prowlarr, which 6.6 checks on the owner's Mac.

export const KEY = 'k'.repeat(32);
export const ORIGIN = 'http://127.0.0.1:9696';

export function schema(
  definitionName: string,
  overrides: Partial<ProwlarrIndexer> = {},
): ProwlarrIndexer {
  return {
    id: 0,
    name: definitionName.toUpperCase(),
    definitionName,
    description: `${definitionName} is a public torrent site`,
    language: 'en-US',
    enable: false,
    privacy: 'public',
    protocol: 'torrent',
    indexerUrls: [`https://${definitionName}.example/`],
    implementation: 'Cardigann',
    configContract: 'CardigannSettings',
    fields: [{ name: 'definitionFile', value: definitionName }],
    appProfileId: 0,
    priority: 25,
    ...overrides,
  };
}

export const SCHEMAS: ProwlarrIndexer[] = [
  schema('torrentscsv', { name: 'TorrentsCSV' }),
  schema('knaben', { name: 'Knaben' }),
  schema('1337x', { name: '1337x' }),
  schema('rutracker-ru', { name: 'RuTracker.RU', language: 'ru-RU' }),
  // Left out of the list: private, Usenet, an address to type, and
  // Prowlarr's own Internet Archive.
  schema('beyondhd', { name: 'BeyondHD', privacy: 'private' }),
  schema('nzbindex', { name: 'NZBIndex', protocol: 'usenet' }),
  schema('Torrent RSS Feed', { name: 'Torrent RSS Feed', indexerUrls: [] }),
  schema('internetarchive', { name: 'Internet Archive' }),
];

export interface FakeProwlarrOptions {
  // Sites whose test fails, with Prowlarr's message.
  failing?: Record<string, string>;
  // Sites whose test gives only a warning.
  warning?: Record<string, string>;
  appProfiles?: { id: number; name: string }[];
}

// Answers like Prowlarr would, and keeps the added indexers.
export function fakeProwlarr({
  failing = {},
  warning = {},
  appProfiles = [{ id: 1, name: 'Standard' }],
}: FakeProwlarrOptions = {}) {
  const added: ProwlarrIndexer[] = [];
  const requests: { method: string; path: string; body: unknown }[] = [];
  let nextId = 1;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  const failure = (message: string, isWarning = false) => ({
    isWarning,
    propertyName: '',
    errorMessage: message,
    severity: isWarning ? 'warning' : 'error',
  });

  const fetch = async (
    input: string | URL | Request,
    init: RequestInit = {},
  ): Promise<Response> => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ method, path: url.pathname + url.search, body });
    const headers = new Headers(init.headers);
    if (headers.get('X-Api-Key') !== KEY) return json({}, 401);
    const path = url.pathname;
    if (method === 'GET' && path === '/api/v1/indexer/schema') {
      return json(SCHEMAS);
    }
    if (method === 'GET' && path === '/api/v1/appprofile') {
      return json(appProfiles);
    }
    if (method === 'GET' && path === '/api/v1/indexer') return json(added);
    if (method === 'POST' && path === '/api/v1/indexer') {
      const name = body.definitionName as string;
      if (failing[name]) return json([failure(failing[name])], 400);
      const force = url.searchParams.get('forceSave') === 'true';
      if (warning[name] && !force) {
        return json([failure(warning[name], true)], 400);
      }
      const indexer = { ...body, id: nextId++ };
      added.push(indexer);
      return json(indexer, 201);
    }
    const one = /^\/api\/v1\/indexer\/(\d+)$/.exec(path);
    if (method === 'DELETE' && one) {
      const index = added.findIndex((item) => item.id === Number(one[1]));
      if (index < 0) return json({ message: 'Not found' }, 404);
      added.splice(index, 1);
      return json({});
    }
    if (method === 'POST' && path === '/api/v1/indexer/testall') {
      const results = added.map((item) => {
        const message = failing[item.definitionName as string];
        return {
          id: item.id,
          isValid: !message,
          validationFailures: message ? [failure(message)] : [],
        };
      });
      return json(results, results.some((item) => !item.isValid) ? 400 : 200);
    }
    return json({ message: 'Not found' }, 404);
  };
  return { fetch, added, requests, failing };
}

export const CLOUDFLARE =
  'Unable to access 1337x.to, blocked by CloudFlare Protection.';
