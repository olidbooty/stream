import { afterEach, describe, expect, it, type Mock, vi } from 'vitest';
import type { SearchAnswer } from '../../server/search.js';
import type { TorrentSummary } from '../../server/torrents-api.js';
import { type Api, ApiError } from './api.js';
import {
  SAMPLE_NOW,
  sampleResult,
  sampleSummary,
  sampleWork,
} from './sample-data.js';
import {
  PAGE_SIZE,
  queryFrom,
  type SearchPageModule,
  searchPage,
} from './search-page.js';

afterEach(() => {
  document.body.replaceChildren();
});

const ANSWER: SearchAnswer = {
  results: [
    sampleResult(),
    sampleResult({ id: 'r2', title: 'Other', infoHash: 'b'.repeat(40) }),
  ],
  errors: [],
};

function setUp({
  search = vi.fn<Api['search']>(async () => ANSWER),
  addSearchResult = vi.fn<Api['addSearchResult']>(async () => sampleSummary()),
  onAdded = vi.fn<(torrent: TorrentSummary) => void>(),
  getPoster = vi.fn<Api['getPoster']>(async () => ({
    poster: null,
    reason: null,
    off: false,
  })),
}: {
  getPoster?: Mock<Api['getPoster']>;
  search?: Mock<Api['search']>;
  addSearchResult?: Mock<Api['addSearchResult']>;
  onAdded?: Mock<(torrent: TorrentSummary) => void>;
} = {}) {
  const page: SearchPageModule = searchPage({
    api: { search, addSearchResult, getPoster },
    onAdded,
    posterCache: new Map(),
    now: () => SAMPLE_NOW,
  });
  document.body.append(page.element);
  page.setShown(true);
  const element = page.element;
  const input = (name: string) =>
    element.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  const type = (name: string, value: string) => {
    input(name).value = value;
    input(name).dispatchEvent(new Event('input', { bubbles: true }));
  };
  const submit = async () => {
    element.querySelector('form')!.requestSubmit();
    await vi.waitFor(() => {
      if (
        element.querySelector('.search__status')?.textContent === 'Searching…'
      ) {
        throw new Error('still searching');
      }
    });
  };
  const tiles = () =>
    Array.from(element.querySelectorAll<HTMLElement>('.search-result'));
  return {
    page,
    element,
    input,
    type,
    submit,
    tiles,
    search,
    addSearchResult,
    onAdded,
    getPoster,
  };
}

const button = (root: ParentNode, text: string) =>
  Array.from(root.querySelectorAll('button')).find(
    (b) => b.textContent === text,
  ) as HTMLButtonElement;

describe('queryFrom', () => {
  const form = { query: 'film', kind: 'any' as const, season: '', episode: '' };

  it('needs words to look for', () => {
    expect(queryFrom({ ...form, query: '  ' })).toBe(
      'Type what to look for first',
    );
    expect(typeof queryFrom({ ...form, query: 'x'.repeat(201) })).toBe(
      'string',
    );
  });

  it('sends season and episode only for TV', () => {
    expect(queryFrom({ ...form, season: '2', episode: '3' })).toEqual({
      query: 'film',
      kind: 'any',
      season: null,
      episode: null,
    });
    expect(
      queryFrom({ ...form, kind: 'tv', season: ' 2 ', episode: '' }),
    ).toEqual({ query: 'film', kind: 'tv', season: 2, episode: null });
  });

  it('refuses a season that is not a whole number', () => {
    expect(queryFrom({ ...form, kind: 'tv', season: '1.5' })).toBe(
      'Season and episode must be whole numbers',
    );
    expect(queryFrom({ ...form, kind: 'tv', episode: '-1' })).toBe(
      'Season and episode must be whole numbers',
    );
  });
});

describe('searchPage', () => {
  it('puts the focus in the search box when shown', async () => {
    const { input } = setUp();
    await vi.waitFor(() => expect(document.activeElement).toBe(input('q')));
  });

  it('says what is missing instead of searching for nothing', async () => {
    const { element, search } = setUp();
    element.querySelector('form')!.requestSubmit();
    expect(search).not.toHaveBeenCalled();
    expect(element.querySelector('.field__error')?.textContent).toBe(
      'Type what to look for first',
    );
  });

  it('shows the season and episode boxes for TV only', async () => {
    const { element, input, type, submit, search } = setUp();
    const episode = element.querySelector<HTMLElement>('.search__episode')!;
    expect(episode.hidden).toBe(true);
    input('kind')
      .form!.querySelector<HTMLInputElement>('input[value="tv"]')!
      .click();
    expect(episode.hidden).toBe(false);
    type('q', 'made up show');
    type('season', '2');
    await submit();
    expect(search).toHaveBeenCalledWith({
      query: 'made up show',
      kind: 'tv',
      season: 2,
      episode: null,
    });
  });

  it('lists the results with a count', async () => {
    const { element, type, submit, tiles } = setUp();
    type('q', 'made up');
    await submit();
    expect(element.querySelector('.search__status')?.textContent).toBe(
      '2 results for “made up”',
    );
    expect(
      tiles().map((t) => t.querySelector('.search-result__name')?.textContent),
    ).toEqual(['Made.Up.Film.2026.1080p.WEB-DL.x264-GRP', 'Other']);
    expect(tiles()[0].querySelector('.search-result__facts')?.textContent).toBe(
      '2.4 GB · 152 seeds · 3 days · Some Indexer',
    );
  });

  it("names a source that failed and still shows the others' results", async () => {
    const { element, type, submit, tiles } = setUp({
      search: vi.fn(async () => ({
        ...ANSWER,
        errors: [{ source: 'Prowlarr', error: 'took too long to answer' }],
      })),
    });
    type('q', 'film');
    await submit();
    expect(element.querySelector('.search__errors')?.textContent).toContain(
      'Prowlarr: took too long to answer',
    );
    expect(tiles()).toHaveLength(2);
  });

  it('says when nothing was found', async () => {
    const { element, type, submit } = setUp({
      search: vi.fn(async () => ({ results: [], errors: [] })),
    });
    type('q', 'nothing');
    await submit();
    expect(element.querySelector('.search__status')?.textContent).toBe(
      'Nothing found for “nothing”',
    );
  });

  it('says why search is off, with a way to Settings', async () => {
    const { element, type, submit } = setUp({
      search: vi.fn(async () => {
        throw new ApiError(503, 'Search is off. Turn it on in Settings');
      }),
    });
    type('q', 'film');
    await submit();
    const banner = element.querySelector<HTMLElement>('.status-banner')!;
    expect(banner.hidden).toBe(false);
    expect(banner.textContent).toContain('Search is off');
    expect(banner.querySelector('a')?.getAttribute('href')).toBe('#settings');
  });

  it("shows the server's refusal beside the box", async () => {
    const { element, type, submit } = setUp({
      search: vi.fn(async () => {
        throw new ApiError(400, 'q must be at most 200 characters');
      }),
    });
    type('q', 'film');
    await submit();
    expect(element.querySelector('.field__error')?.textContent).toBe(
      'q must be at most 200 characters',
    );
  });

  it('opens a tile with "…" and closes it with Less', async () => {
    const { type, submit, tiles } = setUp();
    type('q', 'film');
    await submit();
    const details = tiles()[0].querySelector<HTMLElement>(
      '.search-result__details',
    )!;
    expect(details.hidden).toBe(true);
    button(tiles()[0], '…').click();
    expect(details.hidden).toBe(false);
    expect(details.textContent).toContain('152 seeding, 31 downloading');
    button(tiles()[0], 'Less').click();
    expect(details.hidden).toBe(true);
  });

  it('adds a result by its id and hands the torrent on', async () => {
    const { type, submit, tiles, addSearchResult, onAdded } = setUp();
    type('q', 'film');
    await submit();
    button(tiles()[1], 'Add').click();
    await vi.waitFor(() =>
      expect(onAdded).toHaveBeenCalledWith(sampleSummary()),
    );
    expect(addSearchResult).toHaveBeenCalledWith('r2');
    expect(tiles()[1].textContent).toContain('✓ In your list');
    expect(button(tiles()[0], 'Add')).toBeDefined();
  });

  it('shows why an add failed on its tile', async () => {
    const { type, submit, tiles, onAdded } = setUp({
      addSearchResult: vi.fn(async () => {
        throw new ApiError(404, 'This search result has expired. Search again');
      }),
    });
    type('q', 'film');
    await submit();
    button(tiles()[0], 'Add').click();
    await vi.waitFor(() =>
      expect(tiles()[0].querySelector('[role="alert"]')?.textContent).toBe(
        'This search result has expired. Search again',
      ),
    );
    expect(onAdded).not.toHaveBeenCalled();
    expect(button(tiles()[0], 'Add').disabled).toBe(false);
  });

  it('marks a result that is in the list, from the search or since', async () => {
    const { page, type, submit, tiles } = setUp({
      search: vi.fn(async () => ({
        results: [
          sampleResult({ added: true }),
          sampleResult({ id: 'r2', infoHash: 'b'.repeat(40) }),
        ],
        errors: [],
      })),
    });
    type('q', 'film');
    await submit();
    expect(tiles().map((t) => t.textContent?.includes('In your list'))).toEqual(
      [true, false],
    );
    page.update([sampleSummary({ infoHash: 'b'.repeat(40) })]);
    expect(tiles()[1].textContent).toContain('In your list');
  });

  it('greys results nobody seeds', async () => {
    const { type, submit, tiles } = setUp({
      search: vi.fn(async () => ({
        results: [sampleResult({ seeders: 0 })],
        errors: [],
      })),
    });
    type('q', 'film');
    await submit();
    expect(tiles()[0].dataset.dead).toBe('true');
  });

  it(`draws ${PAGE_SIZE} results at a time`, async () => {
    const many = Array.from({ length: PAGE_SIZE + 5 }, (_, i) =>
      sampleResult({ id: `r${i}`, infoHash: null }),
    );
    const { element, type, submit, tiles } = setUp({
      search: vi.fn(async () => ({ results: many, errors: [] })),
    });
    type('q', 'film');
    await submit();
    expect(tiles()).toHaveLength(PAGE_SIZE);
    button(element, 'Show more (5 left)').click();
    expect(tiles()).toHaveLength(PAGE_SIZE + 5);
  });

  it('keeps only the answer to the latest search', async () => {
    let first: (answer: SearchAnswer) => void = () => {};
    const search = vi
      .fn<Api['search']>()
      .mockImplementationOnce(
        () => new Promise<SearchAnswer>((resolve) => (first = resolve)),
      )
      .mockResolvedValueOnce({
        results: [sampleResult({ title: 'Second' })],
        errors: [],
      });
    const { element, type, tiles } = setUp({ search });
    const form = element.querySelector('form') as HTMLFormElement;
    type('q', 'one');
    form.requestSubmit();
    type('q', 'two');
    // The button is off while searching; Enter in the box still submits.
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(tiles()).toHaveLength(1));
    first({ results: [sampleResult({ title: 'First' })], errors: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(
      tiles().map((t) => t.querySelector('.search-result__name')?.textContent),
    ).toEqual(['Second']);
    expect(element.querySelector('.search__status')?.textContent).toBe(
      '1 result for “two”',
    );
  });

  describe('grouped by film or show (6.9)', () => {
    const FILM = sampleWork('film', 'Made Up Film', 2026);
    const SHOW = sampleWork('show', 'Made Up Show', null, 2);
    const versions = (count: number) =>
      Array.from({ length: count }, (_, i) =>
        sampleResult({ id: `f${i}`, infoHash: null, work: FILM }),
      );
    const groups = (element: HTMLElement) =>
      Array.from(element.querySelectorAll<HTMLElement>('.search-group'));

    it('shows one heading per film with its versions underneath', async () => {
      const { element, type, submit, tiles } = setUp({
        search: vi.fn(async () => ({
          results: [
            ...versions(2),
            sampleResult({ id: 's', infoHash: null, work: SHOW }),
            sampleResult({ id: 'o', title: 'Other', infoHash: null }),
          ],
          errors: [],
        })),
      });
      type('q', 'made up');
      await submit();
      expect(
        groups(element).map((g) => g.querySelector('h3')?.textContent),
      ).toEqual(['Made Up Film', 'Made Up Show']);
      expect(
        groups(element)[0].querySelector('.search-group__facts')?.textContent,
      ).toBe('Film · 2026 · 2 versions');
      // Every version is still a tile with its full name and Add.
      expect(tiles()).toHaveLength(4);
      expect(
        groups(element)[0].querySelectorAll('.search-result'),
      ).toHaveLength(2);
    });

    it('asks for each group’s poster and shows it', async () => {
      const getPoster = vi.fn<Api['getPoster']>(async (query) => ({
        poster: {
          title: `${query.title} (database)`,
          year: 2025,
          image: '/api/posters/images/abc',
          from: 'TMDB',
        },
        reason: null,
        off: false,
      }));
      const { element, type, submit } = setUp({
        getPoster,
        search: vi.fn(async () => ({ results: versions(2), errors: [] })),
      });
      type('q', 'made up');
      await submit();
      await vi.waitFor(() =>
        expect(element.querySelector('.search-group img')).not.toBeNull(),
      );
      expect(getPoster).toHaveBeenCalledTimes(1);
      expect(getPoster).toHaveBeenCalledWith({
        kind: 'film',
        title: 'Made Up Film',
        year: 2026,
      });
      expect(
        element.querySelector('.search-group img')?.getAttribute('src'),
      ).toBe('/api/posters/images/abc');
      expect(element.querySelector('.search-group h3')?.textContent).toBe(
        'Made Up Film (database)',
      );
    });

    it('shows the first letter without a poster, and asks once per title', async () => {
      const getPoster = vi
        .fn<Api['getPoster']>()
        .mockResolvedValue({ poster: null, reason: null, off: false });
      const { element, type, submit } = setUp({
        getPoster,
        search: vi.fn(async () => ({ results: versions(1), errors: [] })),
      });
      type('q', 'made up');
      await submit();
      await vi.waitFor(() =>
        expect(
          element
            .querySelector('.search-group__poster')
            ?.getAttribute('data-loading'),
        ).toBe('false'),
      );
      expect(element.querySelector('.search-group__poster')?.textContent).toBe(
        'M',
      );

      type('q', 'other');
      await submit();
      // A new search asks again only for titles it hasn't asked about.
      expect(getPoster).toHaveBeenCalledTimes(1);
    });

    it('draws no poster boxes while posters are off', async () => {
      const { element, type, submit } = setUp({
        getPoster: vi.fn(async () => ({
          poster: null,
          reason: 'Posters are off',
          off: true,
        })),
        search: vi.fn(async () => ({ results: versions(1), errors: [] })),
      });
      type('q', 'made up');
      await submit();
      await vi.waitFor(() =>
        expect(element.querySelector('.search-group__poster')).toBeNull(),
      );
      expect(element.querySelector('.search-group h3')?.textContent).toBe(
        'Made Up Film',
      );
    });

    it('hides versions after the first three until asked', async () => {
      const { element, type, submit, tiles } = setUp({
        search: vi.fn(async () => ({ results: versions(5), errors: [] })),
      });
      type('q', 'made up');
      await submit();
      expect(tiles()).toHaveLength(3);
      button(element, '2 more versions').click();
      expect(tiles()).toHaveLength(5);
      button(element, 'Fewer versions').click();
      expect(tiles()).toHaveLength(3);
    });
  });
});
