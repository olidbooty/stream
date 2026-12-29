import { render } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { PosterAnswer } from '../../server/posters.js';
import type { SearchKind, SearchQuery } from '../../server/prowlarr.js';
import type { SearchAnswer, SearchWork } from '../../server/search.js';
import type { TorrentSummary } from '../../server/torrents-api.js';
import { type Api, ApiError } from './api.js';
import { SETTINGS_HREF } from './player-route.js';
import { groupResults, VERSIONS_SHOWN } from './search-groups.js';
import type { Result } from './search-text.js';
import { Button, LinkButton } from './ui/button.js';
import { el } from './ui/dom.js';
import { Field } from './ui/field.js';
import { SearchGroup } from './ui/search-group.js';
import { SearchResultTile } from './ui/search-result.js';

// Step 6.3: the one-stop search page at #search (Decision #44). One query
// goes to every source at once and the results come back in one list, best
// seeded first; Add starts one and the page goes back to the torrent list.
// Built for a phone first, since the TV has no keyboard.

// The server's own limits (server/search-api.ts), checked here first so a
// mistake is shown beside the box straight away.
export const MAX_QUERY_LENGTH = 200;
const NUMBER = /^(0|[1-9][0-9]{0,3})$/;

// Films, shows and lone results drawn at first; "Show more" draws the next
// lot.
export const PAGE_SIZE = 30;

const KINDS: { kind: SearchKind; label: string }[] = [
  { kind: 'any', label: 'Any' },
  { kind: 'film', label: 'Film' },
  { kind: 'tv', label: 'TV' },
];

export interface SearchForm {
  query: string;
  kind: SearchKind;
  season: string;
  episode: string;
}

// The form as a query, or the problem to show.
export function queryFrom(form: SearchForm): SearchQuery | string {
  const query = form.query.trim();
  if (!query) return 'Type what to look for first';
  if (query.length > MAX_QUERY_LENGTH) {
    return `Use at most ${MAX_QUERY_LENGTH} characters`;
  }
  const number = (text: string): number | null | undefined => {
    const value = text.trim();
    if (!value) return null;
    return NUMBER.test(value) ? Number(value) : undefined;
  };
  const tv = form.kind === 'tv';
  const season = tv ? number(form.season) : null;
  const episode = tv ? number(form.episode) : null;
  if (season === undefined || episode === undefined) {
    return 'Season and episode must be whole numbers';
  }
  return { query, kind: form.kind, season, episode };
}

export type SearchStatus =
  | { phase: 'idle' }
  | { phase: 'searching' }
  // No source can search now (a 503), with the server's reason.
  | { phase: 'off'; message: string }
  | { phase: 'failed'; message: string }
  | { phase: 'done'; query: string; answer: SearchAnswer };

export function statusText(status: SearchStatus): string {
  switch (status.phase) {
    case 'searching':
      return 'Searching…';
    case 'done': {
      const count = status.answer.results.length;
      if (count === 0) return `Nothing found for “${status.query}”`;
      return `${count} ${count === 1 ? 'result' : 'results'} for “${status.query}”`;
    }
    default:
      return '';
  }
}

// Step 6.9: posters asked for so far, by group, kept for the page's life so
// searching again doesn't ask again. The server keeps them for longer.
export type PosterCache = Map<string, Promise<PosterAnswer>>;

const SHARED_POSTERS: PosterCache = new Map();

export function askPoster(
  api: Pick<Api, 'getPoster'>,
  cache: PosterCache,
  work: SearchWork,
): Promise<PosterAnswer> {
  const key = `${work.kind}:${work.title}:${work.year ?? ''}`;
  let answer = cache.get(key);
  if (!answer) {
    answer = api
      .getPoster({ kind: work.kind, title: work.title, year: work.year })
      .catch(
        (): PosterAnswer => ({
          poster: null,
          reason: 'Couldn’t get a poster',
          off: false,
        }),
      );
    cache.set(key, answer);
  }
  return answer;
}

export interface SearchPageProps {
  api: Pick<Api, 'search' | 'addSearchResult' | 'getPoster'>;
  posterCache?: PosterCache;
  // Info hashes in the torrent list now, so a result added since the search
  // says so too.
  inList: ReadonlySet<string>;
  now: () => number;
  // After an add; main.tsx refreshes the list and shows it.
  onAdded(torrent: TorrentSummary): void;
  // Shown with the page: the search box takes the focus if nothing has
  // been searched yet.
  shown?: boolean;
  // For the gallery and tests: a page already in some state.
  initial?: {
    form?: Partial<SearchForm>;
    status?: SearchStatus;
    // By group key; the gallery shows answers without asking.
    posters?: ReadonlyMap<string, PosterAnswer>;
  };
}

const EMPTY: SearchForm = { query: '', kind: 'any', season: '', episode: '' };

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Something went wrong';
}

export function SearchPage({
  api,
  inList,
  now,
  onAdded,
  shown = true,
  initial,
  posterCache = SHARED_POSTERS,
}: SearchPageProps) {
  const [form, setForm] = useState<SearchForm>({
    ...EMPTY,
    ...initial?.form,
  });
  const [status, setStatus] = useState<SearchStatus>(
    initial?.status ?? { phase: 'idle' },
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [adding, setAdding] = useState<string | null>(null);
  const [addErrors, setAddErrors] = useState<ReadonlyMap<string, string>>(
    new Map(),
  );
  const [addedHere, setAddedHere] = useState<ReadonlySet<string>>(new Set());
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [posters, setPosters] = useState<ReadonlyMap<string, PosterAnswer>>(
    initial?.posters ?? new Map(),
  );
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set());
  // Answers to an older search are dropped if a newer one was sent.
  const latest = useRef(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (shown && status.phase === 'idle') input.current?.focus();
  }, [shown]);

  const change = (patch: Partial<SearchForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setFormError(null);
  };

  async function onSubmit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const query = queryFrom(form);
    if (typeof query === 'string') {
      setFormError(query);
      return;
    }
    // Closes the phone's keyboard so the results have the screen.
    input.current?.blur();
    const ticket = ++latest.current;
    setStatus({ phase: 'searching' });
    setExpanded(new Set());
    setOpenGroups(new Set());
    setAddErrors(new Map());
    setLimit(PAGE_SIZE);
    try {
      const answer = await api.search(query);
      if (ticket !== latest.current) return;
      setStatus({ phase: 'done', query: query.query, answer });
    } catch (err) {
      if (ticket !== latest.current) return;
      if (err instanceof ApiError && err.status === 400) {
        setFormError(err.message);
        setStatus({ phase: 'idle' });
      } else if (err instanceof ApiError && err.status === 503) {
        setStatus({ phase: 'off', message: err.message });
      } else {
        setStatus({
          phase: 'failed',
          message: `Search didn’t work: ${errorMessage(err)}`,
        });
      }
    }
  }

  async function add(result: Result): Promise<void> {
    setAdding(result.id);
    setAddErrors((current) => {
      const next = new Map(current);
      next.delete(result.id);
      return next;
    });
    try {
      const torrent = await api.addSearchResult(result.id);
      setAddedHere((current) => new Set(current).add(result.id));
      onAdded(torrent);
    } catch (err) {
      setAddErrors((current) =>
        new Map(current).set(result.id, errorMessage(err)),
      );
    } finally {
      setAdding(null);
    }
  }

  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const toggleGroup = (key: string) =>
    setOpenGroups((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const results: readonly Result[] =
    status.phase === 'done' ? status.answer.results : [];
  const items = useMemo(() => groupResults(results), [results]);
  const shownItems = items.slice(0, limit);

  // Asks for the posters of the groups on screen, a few at a time on the
  // server's side; each answer is drawn as it comes.
  useEffect(() => {
    if (initial?.posters) return;
    let current = true;
    for (const item of shownItems) {
      if (item.type !== 'group' || posters.has(item.key)) continue;
      void askPoster(api, posterCache, item.work).then((answer) => {
        if (!current) return;
        setPosters((known) => new Map(known).set(item.key, answer));
      });
    }
    return () => {
      current = false;
    };
  }, [items, limit]);
  // Posters are off when any answer says so: no picture boxes then.
  const postersOff = [...posters.values()].some((answer) => answer.off);
  const sourceErrors = status.phase === 'done' ? status.answer.errors : [];
  const time = now();

  const tile = (result: Result) => (
    <SearchResultTile
      key={result.id}
      result={result}
      added={
        result.added ||
        addedHere.has(result.id) ||
        (result.infoHash !== null && inList.has(result.infoHash))
      }
      expanded={expanded.has(result.id)}
      adding={adding === result.id}
      error={addErrors.get(result.id) ?? null}
      now={time}
      onToggle={() => toggle(result.id)}
      onAdd={() => void add(result)}
    />
  );

  return (
    <>
      <h2 id="search-heading">Search for torrents</h2>
      <form class="search__form" noValidate onSubmit={onSubmit}>
        <div class="search__row">
          <Field
            label="Search for"
            type="search"
            name="q"
            autocomplete="off"
            enterkeyhint="search"
            maxLength={MAX_QUERY_LENGTH}
            placeholder="A film or show"
            value={form.query}
            inputRef={input}
            error={formError}
            onInput={(event) => change({ query: event.currentTarget.value })}
          />
          <Button
            variant="primary"
            type="submit"
            disabled={status.phase === 'searching'}
          >
            Search
          </Button>
        </div>
        <fieldset class="search__kinds">
          <legend class="visually-hidden">Look for</legend>
          {KINDS.map(({ kind, label }) => (
            <label class="search__kind" key={kind}>
              <input
                type="radio"
                name="kind"
                value={kind}
                checked={form.kind === kind}
                onChange={() => change({ kind })}
              />
              <span>{label}</span>
            </label>
          ))}
        </fieldset>
        {/* Sent to Prowlarr as a TV search; both are optional. */}
        <div class="search__episode" hidden={form.kind !== 'tv'}>
          <Field
            label="Season"
            type="text"
            name="season"
            inputMode="numeric"
            autocomplete="off"
            maxLength={4}
            value={form.season}
            onInput={(event) => change({ season: event.currentTarget.value })}
          />
          <Field
            label="Episode"
            type="text"
            name="episode"
            inputMode="numeric"
            autocomplete="off"
            maxLength={4}
            value={form.episode}
            onInput={(event) => change({ episode: event.currentTarget.value })}
          />
        </div>
      </form>
      <p
        class="status-banner"
        data-tone="warning"
        role="status"
        hidden={status.phase !== 'off' && status.phase !== 'failed'}
      >
        {status.phase === 'off' || status.phase === 'failed'
          ? status.message
          : ''}
        {status.phase === 'off' && (
          <LinkButton href={SETTINGS_HREF}>Settings</LinkButton>
        )}
      </p>
      {/* A source that failed or is off; the others' results still show. */}
      {sourceErrors.length > 0 && (
        <ul class="search__errors">
          {sourceErrors.map(({ source, error }) => (
            <li class="torrent__warning" key={source}>
              <span aria-hidden="true">⚠ </span>
              {`${source}: ${error}`}
            </li>
          ))}
        </ul>
      )}
      <p class="search__status" role="status">
        {statusText(status)}
      </p>
      {items.length > 0 && (
        <ul class="search__results">
          {shownItems.map((item) => {
            if (item.type === 'result') return tile(item.result);
            const open = openGroups.has(item.key);
            const versions = open
              ? item.results
              : item.results.slice(0, VERSIONS_SHOWN);
            return (
              <SearchGroup
                key={item.key}
                work={item.work}
                results={item.results}
                poster={posters.get(item.key) ?? null}
                showPoster={!postersOff}
                hidden={item.results.length - versions.length}
                open={open}
                onToggle={() => toggleGroup(item.key)}
              >
                {versions.map(tile)}
              </SearchGroup>
            );
          })}
        </ul>
      )}
      {items.length > limit && (
        <Button onClick={() => setLimit((current) => current + PAGE_SIZE)}>
          {`Show more (${items.length - limit} left)`}
        </Button>
      )}
    </>
  );
}

export interface SearchPageModule {
  element: HTMLElement;
  // The torrent list changed (live updates).
  update(torrents: readonly TorrentSummary[]): void;
  setShown(shown: boolean): void;
}

export function searchPage({
  api,
  onAdded,
  now = Date.now,
  posterCache = SHARED_POSTERS,
}: Pick<SearchPageProps, 'api' | 'onAdded'> & {
  now?: () => number;
  posterCache?: PosterCache;
}): SearchPageModule {
  const element = el('section', {
    className: 'search',
    attrs: { 'aria-labelledby': 'search-heading' },
  });
  let inList: ReadonlySet<string> = new Set();
  let shown = false;
  const draw = () =>
    render(
      <SearchPage
        api={api}
        inList={inList}
        now={now}
        onAdded={onAdded}
        shown={shown}
        posterCache={posterCache}
      />,
      element,
    );
  draw();
  return {
    element,
    update(torrents) {
      inList = new Set(torrents.map((torrent) => torrent.infoHash));
      if (shown) draw();
    },
    setShown(value) {
      shown = value;
      element.hidden = !value;
      draw();
    },
  };
}
