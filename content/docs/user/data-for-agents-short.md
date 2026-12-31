---
title: 'Data and dashboards for agents: the short reference'
description: 'Worked examples first, then the rules, for reading datasets and making dashboards and views; each detail is one read_docs call away by section name.'
---

The essentials of [Data and dashboards for agents](/docs/data-for-agents), short enough to read at once. For any detail, read one section: `read_docs` with `/docs/data-for-agents/<section>` (names below). Everything you make is a draft only the person sees: never publish it; tell them where to find it.

## Look at the data

1. `list_data_sources {}`: each dataset's `id`. Use the id, never the name.
2. `describe_source { "source": "ds_example" }`: tables, fields and each field's `kind`. Never rows.
3. `preview_query` with a spec (at most 50 rows back):

```json
{
    "spec": {
        "source": { "dataset": "ds_example", "table": "orders" },
        "filter": { "field": "status", "op": "is", "value": "settled" },
        "groupBy": [{ "field": "region" }],
        "measures": [{ "name": "net", "op": "sum", "field": "net" }],
        "sort": [{ "field": "net", "dir": "desc" }]
    }
}
```

## Make a dashboard

Check with `validate_dashboard`, look with `preview_dashboard`, then save with `create_dashboard`, each with the same `definition`:

```json
{
    "definition": {
        "schema": 1,
        "title": "Sales",
        "sources": { "orders": { "dataset": "ds_example", "table": "orders" } },
        "parameters": [
            {
                "name": "range",
                "label": "Date range",
                "kind": "window",
                "default": "trailing_12_months",
                "remember": "url"
            }
        ],
        "layout": { "rows": [{ "blocks": ["this_month", "per_month"], "widths": [1, 2] }] },
        "blocks": {
            "this_month": {
                "type": "tiles",
                "title": "This month",
                "query": {
                    "source": "orders",
                    "time": { "field": "paid_on" },
                    "window": "this_month",
                    "compare": "previous",
                    "measures": [{ "name": "net", "op": "sum", "field": "net" }]
                },
                "tiles": [{ "measure": "net", "label": "Net sales", "comparison": "net:previous" }]
            },
            "per_month": {
                "type": "bar",
                "title": "Net per month",
                "xLabel": "Month",
                "bucket": "month",
                "query": {
                    "source": "orders",
                    "time": { "field": "paid_on", "bucket": "month" },
                    "window": { "$param": "range" },
                    "measures": [{ "name": "net", "op": "sum", "field": "net" }]
                },
                "series": [{ "column": "net", "label": "Net sales" }]
            }
        }
    }
}
```

`range` is the date range over the whole dashboard: start with one when the data has dates, in exactly this shape. Blocks with `"window": { "$param": "range" }` follow it; one with `windows` keeps its own dates. "Give this dashboard a date range": read `/docs/data-for-agents/examples/date-range` first.

## Change a dashboard

`read_dashboard { "id": "db_1" }`, then `update_dashboard` at the `version` you read, with a JSON Patch (or a whole `definition`):

```json
{
    "id": "db_1",
    "baseVersion": 1,
    "patch": [{ "op": "replace", "path": "/blocks/this_month/tiles/0/label", "value": "Net revenue" }]
}
```

The answer has `version` 2. A `dashboards.conflict` answer means someone saved first: read it again and patch from its `version`.

## Make a view

`create_view` makes a personal view of a table:

```json
{
    "source": "ds_example",
    "table": "orders",
    "definition": {
        "name": "Biggest orders",
        "layout": "table",
        "query": { "sort": [{ "field": "net", "dir": "desc" }] },
        "fields": [{ "field": "id" }, { "field": "net" }],
        "options": {}
    }
}
```

`update_view` on a shared view saves the person's draft of it; `list_views` gives each view's `version` for `baseVersion`.

## Rules

**Query spec.** JSON, never SQL. `source`: `{ dataset, table }` (in a dashboard, a name from `sources`). `measures`: `{ name, op, field? }`, `op` one of `count`, `count_distinct`, `sum`, `avg`, `min`, `max`, or `{ name, expr: { div: ["a", "b"] } }`. `groupBy`: up to 3 `{ field }`. `time`: `{ field, bucket? }` (`day` to `year`). `window` needs `time`: `this_month`, `previous_month`, `ytd`, `previous_year`, `trailing_12_months`; `windows` adds `<measure>:<window>` columns, each all of the period it names. In a dashboard's block, `compare` (`previous` or `previous_year`) adds `<measure>:previous` or `<measure>:previous_year`: of a month that isn't over, only as many days of the earlier one. Use it for `this_month` and `ytd`, unless the person asks for the whole month. `filter`: `{ field, op, value }` or `{ all: [...] }`, `{ any: [...] }`; the field's `kind` decides the operators. `sort`: `[{ field, dir }]`. No `limit`: sort `desc` for a top list.

**Definition.** `schema` 1, `title`, `sources`, `layout`, `blocks`. Every block in `layout.rows` once, at most 4 a row. Block types: `tiles`, `bar`, `line`, `table`, `text`, `callout`, `notes`. A chart needs a time bucket; its `series` and a tile's `measure` name a measure, `<measure>:<window>` or `<measure>:<compare>`. At most 40 blocks and 10 sources.

**Problems.** `{ ok: false, problems }` lists each problem with its path: fix them all, then check again.

## Codes

- `not_found`: a dataset you can't read, or a name instead of an id.
- `dashboards.conflict`, `view_conflict`: saved since `baseVersion`; read again.
- `dashboards.drafts_only`: published; make a copy with `create_dashboard`.
- `dataspace.view_draft_exists`: send the draft's `draftUpdatedAt`.
- `dashboards.forbidden`, `read_only`: the person can't change it.

## Sections

`/docs/data-for-agents/<section>`, each one read:

- `access`: scopes, limits, reading an answer
- `tools`: every tool's input and answer
- `query-spec`, `fields`: the spec in full; operators per kind
- `definition`, `blocks`, `parameters`, `date-range`: sources, limits, block fields, parameters and checks, the date range
- `patches`, `versions`: JSON Patch; versions and conflicts
- `views`: the view tools and definition
- `codes`: every error code
- `examples/look-at-data`, `examples/dashboard`, `examples/monthly-chart`, `examples/array-count`, `examples/date-range`, `examples/patch`, `examples/view`
