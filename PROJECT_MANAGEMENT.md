# Project management

How work on `stream` is planned and tracked, and how code changes map back to
the plan.

## Where things live

| What | Where |
| ---- | ----- |
| Project tracker (source of truth for steps, status and schedule) | [Torrent Streaming Project Tracker](https://docs.google.com/spreadsheets/d/1lwJskbvXaFX3hABsaq_NtmT3VclYJ7OXIsRmnb8Go9s/edit) (Google Sheets) |
| Original plan the tracker was built from | "Torrent Streaming Project Plan" in the same Google Drive. Kept for reference, not updated |
| Code, branches and pull requests | This repository |
| Setup and scripts | [README.md](README.md) |
| Test conventions | [TESTING.md](TESTING.md) |
| Design, WebTorrent constraints and decisions taken | [ARCHITECTURE.md](ARCHITECTURE.md) |

The tracker is private to the project owner's Google account. Ask the owner for
access if the link doesn't open for you.

## The tracker

The spreadsheet has seven tabs:

- **Dashboard**: progress per milestone and priority, the planned finish date,
  and counts of overdue and late steps. Every number is calculated, so nothing
  here needs editing.
- **Tracker**: one row per step. This is where all updates happen.
- **Timeline**: a weekly Gantt-style view of each step's planned dates. The
  current week is highlighted and finished steps are green. It mirrors the
  Tracker row for row.
- **Risks & Decisions**: open questions, the steps they affect, and the step
  each one must be decided before.
- **Feature Ideas**: unplanned ideas scored for interest, novelty and
  usefulness. A picked idea becomes a Tracker step and its Status says which.
- **Startup Options**: ways to package and start the server, scored the same
  way.
- **Bugs**: problems found after a step was merged, with their status.

### Tracker columns

Yellow cells are inputs. Blue text marks assumptions you can change. Every
other cell is a formula, so don't type over it.

| Column | Type | Meaning |
| ------ | ---- | ------- |
| Step ID | input | `<milestone>.<n>`, e.g. `2.1`. A letter marks a step split from or added next to another, e.g. `4.3a`. Stored as text, so `1.10` stays distinct from `1.1` |
| Milestone | input | One of the milestones below; the Dashboard groups by this exact text |
| Step | input | What the step delivers |
| Status | input | `Not Started`, `In Progress`, `Blocked` or `Done` |
| Priority | input | `High`, `Medium` or `Low` |
| Depends On | input | Step ID this step waits for, or `None` |
| Ready? | formula | `Ready` once the dependency is `Done`, otherwise `Blocked`. `Complete` when the step itself is `Done` |
| Est. Days | input | Estimate in whole working days |
| Planned Start / Planned End | formula | See [Scheduling](#scheduling) |
| Schedule | formula | `Overdue` if not done after Planned End; once done, `On time` or `Late` against Planned End |
| Owner | input | Who is doing it |
| Actual Start / Completed Date | input | Dates the work actually started and finished |
| Technical Notes / Risks | input | Implementation notes. `NEW` marks steps added after the original plan |

The project start date is in cell `D3` of the Tracker tab.

### Scheduling

- Dates count working days only (Monday to Friday).
- A step with no dependency starts on the project start date.
- Any other step starts the working day after its dependency ends. If the
  dependency is `Done` and has a Completed Date, that date is used. Otherwise
  its Planned End is used.
- Planned End is Planned Start plus Est. Days, minus one.
- Steps that don't depend on each other are scheduled in parallel. One person
  working alone will in practice do them one after another, so treat the
  finish date as optimistic.

So when you mark a step `Done` with its real Completed Date, everything that
depends on it moves earlier or later to match.

## Milestones

| Milestone | Steps | Covers |
| --------- | ----- | ------ |
| M1 - Setup: project skeleton | 1.1–1.3 | npm workspace, Express and WebTorrent, static file server |
| M2 - Setup: frontend, network & testing | 1.4–1.10 | Vite, LAN access, Vitest, smoke tests, WebTorrent mock, TypeScript migration |
| M3 - WebTorrent on the server | 2.1–2.8 | Node WebTorrent client, torrent API, metadata, live swarm state, frontend, peer connectivity, component gallery, in-app how-to guide |
| M4 - Playback | 3.1–3.15 | Picking the media file, HTTP range streaming, piece prioritisation, `<video>` playback, pause and resume, buffer health, the move to Preact and custom player controls, a VLC playlist and DLNA browsing for the TV, next-episode download, episode names and play-next |
| M5 - Codecs & storage hardening | 4.1–4.6 | Codec audit, unsupported-format errors, disk limits and cleanup, optional native ffmpeg, Playwright e2e, and showing what a torrent holds as it is added |
| M6 - Always on: packaging & discovery | 5.1–5.3 | Docker image and compose file for a Pi or NAS, finding the server as `stream.local` and a QR code of its LAN address, streaming a folder of your own videos |
| M7 - Finding torrents | 6.0–6.9a | Searching for torrents from one page in stream: Prowlarr run by stream out of sight with its indexers chosen in Settings, and the Internet Archive searched directly (6.0 trial done; 6.1 search API, 6.1a Internet Archive source, 6.2 running Prowlarr, 6.3 search page, 6.4 Settings and 6.5 docs built; 6.6 checks on the owner's devices and 6.7 Docker to come), then results grouped by film or show with posters from TMDB and TVmaze (6.9, checked on the owner's Mac in 6.9a) |

The Dashboard shows live progress for each milestone.

## Working on a step

1. Check the step shows `Ready` in the Tracker, and read its row in
   Risks & Decisions if it has one. For example, the chunk store had to be
   chosen before step 2.1.
2. Set its Status to `In Progress` and fill in Actual Start.
3. Branch off the latest `main`.
4. Prefix commit messages with the step ID, e.g. `2.1: Instantiate WebTorrent client`.
   Commits that don't belong to a step (docs, tooling) have no prefix.
5. Before opening a pull request, make sure these pass:
   ```sh
   npm run lint
   npm run typecheck
   npm test
   npm run build
   ```
   If the change touches adding torrents, streaming, the player or the
   page's layout, run `npm run test:e2e` too (step 4.5, with its phone-width
   check).
   Add or update tests as described in [TESTING.md](TESTING.md). Pull requests
   have no CI, so these local runs are the only check before merging. After
   a merge, the gallery workflow runs lint, typecheck and the tests on `main`
   before it publishes the component gallery.
6. Open a pull request against `main`, with the step ID and name in the title.
   PRs are merged with a merge commit. In the description, cover:
   - what the step delivers, and anything from its row it doesn't
   - decisions made, with the Risks & Decisions number
   - how it was tested: the automated tests added, plus anything checked by
     hand in a browser (see [TESTING.md](TESTING.md#manual-testing))
   - for a change you can see on the page, a screenshot at 360 px wide, from
     the gallery or the page. A phone width needs no phone: use the browser's
     device toolbar or Playwright. Checks on real phones, TVs, Safari and
     screen readers are separate, and a PR that skips them says so
   - follow-ups for later steps

   If the step changes how things are set up, run, tested or structured,
   update [README.md](README.md), [TESTING.md](TESTING.md) or
   [ARCHITECTURE.md](ARCHITECTURE.md) in the same PR. If it changes what
   someone does on the page or in VLC, update the Help guide's text in
   `client/src/help-guide.tsx` too (step 2.8).
7. Once it's merged, set the step to `Done` and fill in its Completed Date.
   That unblocks dependent steps and updates their planned dates.

If a step can't continue, set its Status to `Blocked` and note why in
Technical Notes / Risks. If the reason is a decision, add it to Risks & Decisions.

## Decisions

The Risks & Decisions tab lists open questions and the step each must be
settled before. Don't start that step while its decision is `Open`.

To record a decision:

1. Fill in Decision / Outcome with what was chosen and the main reason, and
   set Status to `Decided`. Use `Not Needed` if the question no longer applies.
2. Summarise it in [ARCHITECTURE.md](ARCHITECTURE.md#decisions) if it
   shapes the code, so the reasoning sits next to it in the repo.
3. If it changes the plan, update the affected Tracker rows (steps, estimates,
   dependencies or notes) as described in [Changing the plan](#changing-the-plan).

A decision that needs a spike to answer (for example, whether browser peers
are enough) can be its own step. Add it before the step it unblocks.

## Changing the plan

### Adding a step

1. Insert a row **inside** the existing step rows, not below the last one,
   preferably right after the step it depends on. The Dashboard ranges and
   colour rules then grow to include it automatically.
2. Fill in the input columns. Enter the Step ID as text so `1.10` doesn't
   become `1.1`.
3. Copy the formulas for Ready?, Planned Start, Planned End and Schedule from
   the row above, then check two things:
   - Planned Start's lookup ranges (`$A$4:A…`, `$J$4:J…` and so on) end at the
     row directly above.
   - The row directly below still includes the new row in its own ranges.
     Inserting a row can leave the next row's ranges one short, and that shows
     up as `#N/A` dates.
4. A step can only depend on a step in a row **above** it, because the lookup
   only searches upwards.
5. Insert the same row on the Timeline tab, with `=Tracker!A<n>`, `C<n>`,
   `D<n>`, `I<n>` and `J<n>` pointing at the new Tracker row.

### Adding a milestone

Add a row on the Dashboard by copying an existing milestone row, and make sure
the Total row's `SUM` ranges include it. The milestone name must exactly match
the text used in the Tracker's Milestone column.

### Re-estimating

Change Est. Days and the dates recalculate. If the whole plan needs to shift,
change the project start date in `D3`.
