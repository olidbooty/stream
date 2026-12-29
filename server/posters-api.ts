import express, { type ErrorRequestHandler, Router } from 'express';
import { KeyRefused, type Posters } from './posters.js';
import type { WorkKind } from './release-name.js';

const KINDS = new Set<WorkKind>(['film', 'show']);
const MAX_TITLE_LENGTH = 200;
const YEAR = /^(?:19|20)\d\d$/;
const IMAGE_ID = /^[0-9a-f]{24}$/;

// Step 6.9 (Decision #50): a poster per film or show on the Search page,
// the images themselves, and the TMDB key in Settings, which is only ever
// written here, never read back.
export function postersRouter({ posters }: { posters: Posters }): Router {
  const router = Router();

  router.get('/api/search/poster', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { kind, title, year } = req.query;
    if (typeof kind !== 'string' || !KINDS.has(kind as WorkKind)) {
      return res.status(400).json({ error: 'kind must be film or show' });
    }
    const name = typeof title === 'string' ? title.trim() : '';
    if (!name || name.length > MAX_TITLE_LENGTH) {
      return res.status(400).json({
        error: `title must be the film or show's name, at most ${MAX_TITLE_LENGTH} characters`,
      });
    }
    if (year !== undefined && (typeof year !== 'string' || !YEAR.test(year))) {
      return res
        .status(400)
        .json({ error: 'year must be a year such as 1999' });
    }
    res.json(
      await posters.find({
        kind: kind as WorkKind,
        title: name,
        year: year === undefined ? null : Number(year),
      }),
    );
  });

  router.get('/api/posters/images/:id', async (req, res) => {
    if (!IMAGE_ID.test(req.params.id)) {
      return res.status(404).type('text/plain').send('Not Found');
    }
    const image = await posters.image(req.params.id);
    if (!image) return res.status(404).type('text/plain').send('Not Found');
    // An image's address never changes for another picture.
    res.set('Cache-Control', 'private, max-age=2592000, immutable');
    res.type(image.type).sendFile(image.path, { dotfiles: 'allow' });
  });

  router.get('/api/posters', (_req, res) => {
    res.json(posters.status());
  });

  router.put('/api/posters/key', express.json(), async (req, res) => {
    if (!req.is('application/json')) {
      return res.status(415).json({ error: 'Send JSON {"key": "..."}' });
    }
    const key: unknown = req.body?.key;
    if (typeof key !== 'string') {
      return res.status(400).json({ error: 'key must be your TMDB key' });
    }
    try {
      await posters.setKey(key);
    } catch (err) {
      if (err instanceof KeyRefused) {
        return res.status(400).json({ error: err.message });
      }
      const reason =
        err instanceof Error && err.name === 'TimeoutError'
          ? 'it took too long to answer'
          : err instanceof Error && err.message
            ? err.message
            : 'it failed';
      return res.status(502).json({
        error: `Couldn’t check the key with TMDB: ${reason}. Try again`,
      });
    }
    res.json(posters.status());
  });

  router.delete('/api/posters/key', async (_req, res) => {
    await posters.removeKey();
    res.json(posters.status());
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
