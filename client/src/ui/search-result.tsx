import {
  isDead,
  type Result,
  resultDetails,
  resultFacts,
  resultTags,
} from '../search-text.js';
import { Button } from './button.js';
import { useUniqueId } from './dom.js';

export interface SearchResultTileProps {
  result: Result;
  // In the torrent list, from the search or added since.
  added: boolean;
  expanded: boolean;
  // Add was pressed and the server hasn't answered yet.
  adding: boolean;
  // Why Add failed, or null.
  error: string | null;
  now: number;
  onToggle(): void;
  onAdd(): void;
}

// Release names join words with dots or underscores, which a browser
// won't wrap at; a line break may come after each one instead of mid-word.
export function breakable(title: string) {
  return title
    .split(/(?<=[._])/)
    .map((part, i) => (i === 0 ? part : [<wbr key={i} />, part]));
}

// Step 6.3: one search result, kept as small as a closed torrent tile
// (4.6): the name on at most two lines, one line of facts, a few tags and
// "…" for the rest. Add sits at the bottom right, where a thumb finds it on
// a phone, so the name and facts have the tile's whole width.
export function SearchResultTile({
  result,
  added,
  expanded,
  adding,
  error,
  now,
  onToggle,
  onAdd,
}: SearchResultTileProps) {
  const detailsId = useUniqueId('result');
  const tags = resultTags(result);
  return (
    <li
      class="search-result"
      data-dead={String(isDead(result))}
      data-expanded={String(expanded)}
    >
      <div class="search-result__main">
        <button
          class="search-result__name"
          type="button"
          aria-expanded={expanded}
          aria-controls={detailsId}
          onClick={onToggle}
        >
          {breakable(result.title)}
        </button>
        <p class="search-result__facts">{resultFacts(result, now)}</p>
      </div>
      <div class="search-result__tags">
        {tags.map((tag) => (
          <span
            class="search-result__tag"
            data-tone={tag.warning ? 'warning' : undefined}
            key={tag.label}
          >
            {tag.label}
          </span>
        ))}
        <button
          class="torrent__more"
          type="button"
          aria-expanded={expanded}
          aria-controls={detailsId}
          aria-label={expanded ? 'Show less' : 'Show more about this result'}
          onClick={onToggle}
        >
          {expanded ? 'Less' : '…'}
        </button>
      </div>
      <div class="search-result__action">
        {added ? (
          <span class="search-result__added">✓ In your list</span>
        ) : (
          <Button variant="primary" disabled={adding} onClick={onAdd}>
            {adding ? 'Adding…' : 'Add'}
          </Button>
        )}
      </div>
      <div class="search-result__details" id={detailsId} hidden={!expanded}>
        {resultDetails(result, now).map((line) => (
          <p class="torrent__fact" key={line}>
            {line}
          </p>
        ))}
      </div>
      <p class="torrent__error" role="alert" hidden={error === null}>
        {error ?? ''}
      </p>
    </li>
  );
}
