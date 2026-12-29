import type { ComponentChildren } from 'preact';
import type { PosterAnswer } from '../../../server/posters.js';
import type { SearchWork } from '../../../server/search.js';
import { groupFacts, groupTitle, initial } from '../search-groups.js';
import type { Result } from '../search-text.js';
import { useUniqueId } from './dom.js';

export interface SearchGroupProps {
  work: SearchWork;
  results: readonly Result[];
  // The database's answer, or null while it is being asked.
  poster: PosterAnswer | null;
  // False when posters are off: no picture box at all.
  showPoster: boolean;
  // How many versions are drawn and whether there are more to open.
  hidden: number;
  open: boolean;
  onToggle(): void;
  // The version tiles (SearchResultTile).
  children: ComponentChildren;
}

// Step 6.9: one film or show from a search (Decision #50): its poster, the
// clean title and a line of facts, then its versions as result tiles, best
// seeded first. Without a poster, the box shows the title's first letter.
export function SearchGroup({
  work,
  results,
  poster,
  showPoster,
  hidden,
  open,
  onToggle,
  children,
}: SearchGroupProps) {
  const headingId = useUniqueId('group');
  const versionsId = useUniqueId('versions');
  const title = groupTitle(work, poster);
  const image = poster?.poster?.image ?? null;
  return (
    <li class="search-group" aria-labelledby={headingId}>
      <div class="search-group__head">
        {showPoster && (
          <div
            class="search-group__poster"
            data-loading={String(poster === null)}
          >
            {image ? (
              <img src={image} alt="" loading="lazy" decoding="async" />
            ) : (
              <span aria-hidden="true">{initial(title)}</span>
            )}
          </div>
        )}
        <div class="search-group__title">
          <h3 id={headingId}>{title}</h3>
          <p class="search-group__facts">{groupFacts(work, results, poster)}</p>
        </div>
      </div>
      <ul class="search-group__versions" id={versionsId}>
        {children}
      </ul>
      {(hidden > 0 || open) && (
        <button
          class="search-group__more"
          type="button"
          aria-expanded={open}
          aria-controls={versionsId}
          onClick={onToggle}
        >
          {open
            ? 'Fewer versions'
            : `${hidden} more ${hidden === 1 ? 'version' : 'versions'}`}
        </button>
      )}
    </li>
  );
}
