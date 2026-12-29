# Draft: type casts in the dashboard query validator (socio-208)

Status: design only, for the owner's review. Nothing here is built.

## Problem

A column's kind comes from its field setting, else from its stored type
(`packages/shared/src/dataset-query/kinds.ts`). A TEXT column of ISO dates
reads as `text` (or `id` for a key), so `within`, a time field and date
buckets are refused. The fix today is a `date` field setting. The refusal
now names it. A cast would let a query say "read this text as a date" with no
setting, for a dashboard author who can't or won't change the dataset.

## What casts

A closed list, one per target kind, each total (a value that doesn't parse
becomes NULL, never an error):

| Cast           | From     | Reads as                           |
| -------------- | -------- | ---------------------------------- |
| `as: date`     | text, id | `YYYY-MM-DD` (calendar-valid)      |
| `as: datetime` | text, id | ISO date and time, offset or `Z`   |
| `as: number`   | text, id | a plain decimal; no locale formats |

No other targets (`text`, `checkbox`, `json`): they add no dashboard
capability and widen the surface. Dates only is the first release; `number`
follows if asked for.

## Where it goes

Spec shape: wherever a spec names a field (`filter.field`, `time.field`,
`groupBy[].field`, a measure's `field`) it may instead give
`{ field: "day", as: "date" }`. `parseSpec` (`query-spec/check.ts`) accepts the
form; `Checker` resolves it to a _virtual field_ (`SpecField` with `kind: date`,
`baseKind` unchanged, `cast: true`) so every existing check (operators, time
field, buckets, window) applies unchanged. The compiler (`compile.ts`) wraps the
column expression: SQLite `CASE WHEN col GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*' AND date(col) IS NOT NULL THEN date(col) END`;
DuckDB `TRY_CAST(col AS DATE)`. Casting happens in the validator's field table,
so nothing downstream sees a raw string as a date.

## How it meets field kinds

- A field setting wins: casting a column already `date`/`datetime` is a no-op,
  not an error. Casting a kind that can't be text (number, json, file, person)
  is refused: "cast fits text and id fields".
- The cast only changes the kind inside one spec; it never writes a setting.
- Dashboard definitions (`definition.ts`) store specs, so a cast is part of the
  saved definition and gets a schema version bump (additive: older clients
  keep the number and refuse an unknown key, per the file's own rule).
- Result columns keep the time column's name; `timeKind` is `date`.

## Risks

1. **Silent NULLs.** Rows that don't parse drop out of every date window.
   Mitigate: the answer reports a count of rows the cast turned to NULL (like
   `coalesce`'s fallback count in `result.ts`), and the tile shows it.
2. **Performance.** A cast defeats an index on the column and scans. Tables
   are small in dashboards today; the existing row and time limits apply, and
   analytical tables use `TRY_CAST` in the engine.
3. **Time zone and offsets.** A datetime cast converts at the spec's time zone
   exactly as a `datetime` field does; a bare date has none. Needs the same
   tests as datetime fields.
4. **Engine drift.** SQLite and DuckDB parse differently at the edges (`2026-2-3`,
   trailing text). Pin one grammar (strict ISO, checked before the engine's
   parse) and test both engines on the same table.
5. **Two ways to do one thing.** A cast and a setting can disagree across
   dashboards. The refusal keeps recommending the setting; a cast is the
   escape hatch for authors without write access.
6. **Security.** The cast is a closed enum compiled to fixed SQL; no column
   or format string reaches SQL beyond the quoted identifier the compiler
   already uses.

## Open questions for the owner

- Should a cast be allowed for plugin pages, or only dashboards authored in
  the web client?
- Is a visible "N rows unreadable as dates" notice wanted on the tile, or only
  in the query's detail?
- `number` in the first release, or dates only?
