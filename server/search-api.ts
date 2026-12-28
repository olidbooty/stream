import express, { type ErrorRequestHandler, Router } from 'express';
import type { SearchKind, SearchQuery } from './prowlarr.js';
import {
  type SearchAnswer,
  type SearchResults,
  type SearchSource,
  SOURCE_TIMEOUT_MS,
  search,
} from './search.js';
import type { AddOutcome } from './torrents-api.js';

export const MAX_QUERY_LENGTH = 200;
const KINDS = new Set<SearchKind>(['any', 'film', 'tv']);
const NUMBER = /^(0|[1-9][0-9]{0,3})$/;
const RESULT_ID = /^[A-Za-z0-9_-]{1,64}$/;

export const SEARCH_OFF_MESSAGE = 'Search is off. Turn it on in Settings';

export interface SearchRouterOptions {
  sources: readonly SearchSource[];
  results: SearchResults;
  // POST /api/torrents's add path (torrentsRouter().add), so a result is
  // checked and added like a pasted magnet or an uploaded .torrent.
  add: (torrentId: string | Uint8Array) => Promise<AddOutcome>;
  added: (infoHash: string) => boolean;
  timeoutMs?: number;
}

// What GET /api/search answers when no source can search.
export interface SearchOff {
  error: string;
  errors: SearchAnswer['errors'];
}

// The query from ?q=&kind=&season=&episode=, or the reason it is refused.
export function parseQuery(
  query: Record<string, unknown>,
): SearchQuery | string {
  const q = typeof query.q === 'string' ? query.q.trim() : '';
  if (!q) return 'q must be the words to search for';
  if (q.length > MAX_QUERY_LENGTH) {
    return `q must be at most ${MAX_QUERY_LENGTH} characters`;
  }
  const kind = query.kind ?? 'any';
  if (typeof kind !== 'string' || !KINDS.has(kind as SearchKind)) {
    return 'kind must be any, film or tv';
  }
  const number = (name: 'season' | 'episode'): number | null | string => {
    const value = query[name];
    if (value === undefined || value === '') return null;
    if (kind !== 'tv') return `${name} is only for kind=tv`;
    if (typeof value !== 'string' || !NUMBER.test(value)) {
      return `${name} must be a whole number up to 9999`;
    }
    return Number(value);
  };
  const season = number('season');
  if (typeof season === 'string') return season;
  const episode = number('episode');
  if (typeof episode === 'string') return episode;
  return { query: q, kind: kind as SearchKind, season, episode };
}

// Step 6.1: GET /api/search and POST /api/search/add.
export function searchRouter({
  sources,
  results,
  add,
  added,
  timeoutMs = SOURCE_TIMEOUT_MS,
}: SearchRouterOptions): Router {
  const router = Router();

  router.get('/api/search', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const query = parseQuery(req.query);
    if (typeof query === 'string') {
      return res.status(400).json({ error: query });
    }
    const reasons = sources.map((source) => source.unavailable());
    if (reasons.every((reason) => reason !== null)) {
      return res.status(503).json({
        error: reasons[0] ?? SEARCH_OFF_MESSAGE,
        errors: sources.map((source, i) => ({
          source: source.name,
          error: reasons[i] as string,
        })),
      } satisfies SearchOff);
    }
    res.json(await search(query, { sources, results, added, timeoutMs }));
  });

  router.post('/api/search/add', express.json(), async (req, res) => {
    if (!req.is('application/json')) {
      return res.status(415).json({ error: 'Send JSON {"id": "..."}' });
    }
    const id: unknown = req.body?.id;
    if (typeof id !== 'string' || !RESULT_ID.test(id)) {
      return res
        .status(400)
        .json({ error: 'id must be the id of a search result' });
    }
    const hit = results.get(id);
    if (!hit) {
      return res
        .status(404)
        .json({ error: 'This search result has expired. Search again' });
    }
    let torrentId: string | Uint8Array;
    try {
      torrentId = await hit.torrent(AbortSignal.timeout(timeoutMs));
    } catch (err) {
      const reason =
        err instanceof Error && err.name === 'TimeoutError'
          ? 'it took too long to answer'
          : err instanceof Error && err.message
            ? err.message
            : 'it failed';
      return res
        .status(502)
        .json({ error: `Couldn't get this torrent: ${reason}` });
    }
    const outcome = await add(torrentId);
    if ('error' in outcome) {
      return res
        .status(outcome.status)
        .json({ error: outcome.error, ...outcome.extra });
    }
    res
      .status(201)
      .location(`/api/torrents/${outcome.torrent.infoHash}`)
      .json(outcome.torrent);
  });

  const onError: ErrorRequestHandler = (err, _req, res, next) => {
    if (res.headersSent) return next(err);
    if (err?.type === 'entity.parse.failed') {
      return res
        .status(400)
        .json({ error: 'The request body is not valid JSON' });
    }
    next(err);
  };
  router.use(onError);

  return router;
}
