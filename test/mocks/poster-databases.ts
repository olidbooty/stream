// Step 6.9: TMDB and TVmaze as stream asks them, written from their API
// docs (developer.themoviedb.org, tvmaze.com/api), since the cloud sandbox
// can't reach either. Only the fields stream reads are filled in. Step 6.9a
// checks the real ones on the owner's Mac.

export const GOOD_TOKEN = `eyJhbGciOiJIUzI1NiJ9.${'a'.repeat(40)}.${'b'.repeat(20)}`;
export const GOOD_V3_KEY = '0123456789abcdef0123456789abcdef';

// A 1x1 JPEG is enough: stream only checks the type and size.
export const JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff,
  0xd9,
]);

interface Film {
  title: string;
  release_date: string;
  poster_path: string | null;
}

interface Show {
  name: string;
  first_air_date: string;
  poster_path: string | null;
}

const FILMS: Film[] = [
  {
    title: 'Blade Runner 2049',
    release_date: '2017-10-04',
    poster_path: '/gajva2L0rPYkEWjzgFlBXCAVBE5.jpg',
  },
  {
    title: 'Dune',
    release_date: '2021-09-15',
    poster_path: '/d5NXSklXo0qyIYkgV94XAgMIckC.jpg',
  },
  {
    title: 'Dune',
    release_date: '1984-12-14',
    poster_path: '/a3nDwAnKAl0jsSmsGaen3ca5u1d.jpg',
  },
  { title: 'Posterless', release_date: '2020-01-01', poster_path: null },
];

const TV: Show[] = [
  {
    name: 'The Office',
    first_air_date: '2005-03-24',
    poster_path: '/7DJKHzAi83BmQrWLrYYOqcoKfhR.jpg',
  },
];

const TVMAZE = [
  {
    score: 0.9,
    show: {
      name: 'Doctor Who',
      premiered: '1963-11-23',
      image: {
        medium:
          'https://static.tvmaze.com/uploads/images/medium_portrait/1/1963.jpg',
        original:
          'https://static.tvmaze.com/uploads/images/original_untouched/1/1963.jpg',
      },
    },
  },
  {
    score: 0.8,
    show: {
      name: 'Doctor Who',
      premiered: '2005-03-26',
      image: {
        medium:
          'https://static.tvmaze.com/uploads/images/medium_portrait/2/2005.jpg',
        original:
          'https://static.tvmaze.com/uploads/images/original_untouched/2/2005.jpg',
      },
    },
  },
  {
    score: 0.7,
    show: { name: 'The Office', premiered: '2005-03-24', image: null },
  },
];

function words(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function authorised(url: URL, init?: RequestInit): boolean {
  const headers = new Headers(init?.headers);
  const bearer = headers.get('authorization');
  if (bearer) return bearer === `Bearer ${GOOD_TOKEN}`;
  return url.searchParams.get('api_key') === GOOD_V3_KEY;
}

// A fetch that answers like TMDB and TVmaze, and records what was asked.
export function posterDatabases() {
  const asked: URL[] = [];
  const fetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(String(input));
    asked.push(url);
    if (url.hostname === 'api.themoviedb.org') {
      if (!authorised(url, init)) {
        return Response.json(
          { status_code: 7, status_message: 'Invalid API key' },
          { status: 401 },
        );
      }
      if (url.pathname === '/3/authentication') {
        return Response.json({ success: true });
      }
      const query = words(url.searchParams.get('query') ?? '');
      if (url.pathname === '/3/search/movie') {
        const year = url.searchParams.get('year');
        const results = FILMS.filter(
          (film) =>
            words(film.title) === query &&
            (!year || film.release_date.startsWith(year)),
        );
        return Response.json({
          page: 1,
          results,
          total_results: results.length,
        });
      }
      if (url.pathname === '/3/search/tv') {
        const year = url.searchParams.get('first_air_date_year');
        const results = TV.filter(
          (show) =>
            words(show.name) === query &&
            (!year || show.first_air_date.startsWith(year)),
        );
        return Response.json({
          page: 1,
          results,
          total_results: results.length,
        });
      }
      return Response.json({ status_code: 34 }, { status: 404 });
    }
    if (url.hostname === 'api.tvmaze.com' && url.pathname === '/search/shows') {
      const query = words(url.searchParams.get('q') ?? '');
      return Response.json(
        TVMAZE.filter((hit) => words(hit.show.name) === query),
      );
    }
    if (
      url.hostname === 'image.tmdb.org' ||
      url.hostname === 'static.tvmaze.com'
    ) {
      return new Response(JPEG, {
        headers: {
          'Content-Type': 'image/jpeg',
          'Content-Length': String(JPEG.byteLength),
        },
      });
    }
    return new Response('Not Found', { status: 404 });
  };
  return { fetch: fetch as typeof globalThis.fetch, asked };
}
