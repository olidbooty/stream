import express, { type ErrorRequestHandler, Router } from 'express';
import {
  type Indexers,
  IndexersUnavailable,
  UnknownIndexer,
} from './indexers.js';
import { ProwlarrError } from './prowlarr.js';
import type { ProwlarrRunner, ProwlarrStatus } from './prowlarr-runner.js';
import type { SettingsStore } from './settings.js';

export const PROWLARR_OFF: ProwlarrStatus = {
  state: 'off',
  version: null,
  progress: null,
  error: null,
};

export interface ProwlarrRouterOptions {
  // Left out where stream runs no Prowlarr, e.g. in most tests.
  prowlarr?: Pick<ProwlarrRunner, 'status' | 'remove'>;
  indexers?: Pick<Indexers, 'list' | 'setOn' | 'checkAll' | 'forget'>;
  settings: SettingsStore;
}

// Steps 6.2 and 6.4: Prowlarr's state and the sites it searches, for the
// Settings page. Never its key or address (Decision #45).
export function prowlarrRouter({
  prowlarr,
  indexers,
  settings,
}: ProwlarrRouterOptions): Router {
  const router = Router();
  const status = () => prowlarr?.status() ?? PROWLARR_OFF;

  // Whether Prowlarr is installing, running or failed.
  router.get('/api/prowlarr', (_req, res) => {
    res.json(status());
  });

  // The Remove button: turns search off, then stops Prowlarr and deletes its
  // program, data and the sites ticked. The Internet Archive is unaffected.
  router.delete('/api/prowlarr', async (_req, res, next) => {
    try {
      if (settings.get().searchOn) {
        await settings.set({ ...settings.get(), searchOn: false });
      }
      await prowlarr?.remove();
      indexers?.forget();
      res.json(status());
    } catch (err) {
      next(err);
    }
  });

  router.get('/api/prowlarr/indexers', async (_req, res, next) => {
    if (!indexers) {
      return res.json({ available: false, reason: '', indexers: [] });
    }
    try {
      res.json(await indexers.list());
    } catch (err) {
      next(err);
    }
  });

  // Ticks ({"on": true}) or unticks a site. Ticking waits for Prowlarr's
  // test of the site, up to about 2 minutes.
  router.put(
    '/api/prowlarr/indexers/:name',
    express.json(),
    async (req, res, next) => {
      const on = (req.body as { on?: unknown } | undefined)?.on;
      if (!req.is('application/json') || typeof on !== 'boolean') {
        return res.status(400).json({ error: 'Send {"on": true or false}' });
      }
      if (!indexers) return res.status(503).json({ error: status().error });
      try {
        res.json(await indexers.setOn(req.params.name, on));
      } catch (err) {
        next(err);
      }
    },
  );

  // Tests every ticked site again.
  router.post('/api/prowlarr/indexers/check', async (_req, res, next) => {
    if (!indexers) return res.status(503).json({ error: 'Search is off' });
    try {
      res.json(await indexers.checkAll());
    } catch (err) {
      next(err);
    }
  });

  const onError: ErrorRequestHandler = (err, _req, res, next) => {
    if (res.headersSent) return next(err);
    if (err?.type === 'entity.parse.failed') {
      return res
        .status(400)
        .json({ error: 'The request body is not valid JSON' });
    }
    if (err instanceof IndexersUnavailable) {
      return res.status(503).json({ error: err.message });
    }
    if (err instanceof UnknownIndexer) {
      return res.status(404).json({ error: err.message });
    }
    if (err instanceof ProwlarrError) {
      return res.status(502).json({ error: err.message });
    }
    if (err instanceof DOMException && err.name === 'TimeoutError') {
      return res.status(504).json({ error: 'Prowlarr didn’t answer in time' });
    }
    next(err);
  };
  router.use(onError);

  return router;
}
