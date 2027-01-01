---
title: 'Dashboards for agents: the short reference'
description: 'A complete dashboard example, then the definition, the block types, the query spec and the common errors, short enough for an agent to read in one go.'
---

This is enough to make a dashboard for a person. [Data and dashboards for agents](/docs/data-for-agents) has the rest: views, parameters, checks, patches, codes.

1. `list_data_sources`, then `describe_source { "source": "<id>" }`: the dataset id, its tables, and each field's name and kind.
2. Copy the example and change the dataset id, table and field names.
3. `validate_dashboard { "definition": … }`, and fix each problem at its path.
4. `create_dashboard { "definition": … }`. It is a draft only the person sees: never publish it; tell them to open Dashboards.

## Example: a monthly bar chart, this month against last month, a top list

A dataset `ds_example` has an `orders` table: `id`, `region` (text), `status` (text), `net` (number), `paid_on` (datetime).

```json
{
    "schema": 1,
    "title": "Orders",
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
    "layout": { "rows": [{ "blocks": ["this_month"] }, { "blocks": ["per_month", "top_regions"], "widths": [2, 1] }] },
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
            "tiles": [{ "measure": "net", "label": "Net sales", "comparison": "net:previous", "highlight": true }]
        },
        "per_month": {
            "type": "bar",
            "title": "Net sales per month",
            "xLabel": "Month",
            "bucket": "month",
            "query": {
                "source": "orders",
                "time": { "field": "paid_on", "bucket": "month" },
                "window": { "$param": "range" },
                "measures": [{ "name": "net", "op": "sum", "field": "net" }]
            },
            "series": [{ "column": "net", "label": "Net sales" }]
        },
        "top_regions": {
            "type": "table",
            "title": "Top regions",
            "query": {
                "source": "orders",
                "time": { "field": "paid_on" },
                "window": { "$param": "range" },
                "groupBy": [{ "field": "region" }],
                "measures": [{ "name": "orders", "op": "count" }],
                "sort": [{ "field": "orders", "dir": "desc" }]
            },
            "label": { "column": "region", "label": "Region" },
            "columns": [{ "column": "orders", "label": "Orders" }]
        }
    }
}
```

- The tile's `window` is the period shown; `compare` adds `net:previous`, which `comparison` names.
- `range` is the dashboard's date range: start with one over dated data, in exactly this shape. Blocks with `{ "$param": "range" }` follow it; one with `windows` keeps its own dates. Adding one later: `/docs/data-for-agents/examples/date-range`.
- The bar chart's x axis is the query's time bucket: `time` has a `bucket`, and the block's `bucket` is the same.
- The table's `label.column` is the `groupBy` field and each `columns[].column` a measure, sorted `desc` for a top list.

## The definition

`schema` (`1`), `title` (1 to 160 characters), `sources`, `layout`, `blocks`, and optionally `description`, `timeZone`, `parameters` and `checks` (a check with `onFail: "block"` must pass before the person can publish). Unknown keys are refused. Names use letters, digits and `_`, up to 63 characters.

- `layout.rows`: each `{ "blocks": [names], "widths"?: [1 to 12 each] }`, at most 4 blocks a row. Every block is placed exactly once.
- At most 40 blocks, 10 sources, 8 tiles in a block, 6 series in a chart, 20 columns in a table.

## Block types

Every block has a `type` and a `title`.

- `tiles`: `query`, `tiles` of `{ measure, label, comparison?, comparisonLabel?, better?, highlight? }`; `better` is `up`, `down` or `none`; one tile at most is `highlight`.
- `bar` and `line`: `query`, `series` of `{ column, label }`, `xLabel`, optionally `bucket`, and `stacked` for `bar`. There is no `yLabel`: the series' labels name the values.
- `table`: `query`, `label` `{ column, label }`, `columns` of `{ column, label, show? }`; `show` is `value`, `change` or `share`.
- `text` and `notes`: `markdown`. `callout`: `tone` (`info`, `warning`, `success`), `lead`, optionally `markdown`.

## The query spec

JSON, never SQL. In `preview_query`, `source` is `{ "dataset": "<id>", "table": "<name>" }`:

```json
{
    "source": { "dataset": "ds_example", "table": "orders" },
    "filter": { "field": "status", "op": "is", "value": "settled" },
    "groupBy": [{ "field": "region" }],
    "measures": [{ "name": "net", "op": "sum", "field": "net" }],
    "sort": [{ "field": "net", "dir": "desc" }],
    "totals": true
}
```

- `measures`: `{ name, op, field? }`, `op` one of `count`, `count_distinct`, `sum`, `avg`, `min`, `max` (`count` without `field` counts rows); or `{ name, expr: { div: ["a", "b"] } }` (`add`, `sub`, `mul`, `div`) over other measures.
- `groupBy`: up to 3 `{ field }`. `time`: `{ field, bucket? }`, `bucket` one of `day`, `week`, `month`, `quarter`, `year`.
- `window` needs `time`: `this_month`, `previous_month`, `ytd`, `previous_year`, `trailing_12_months` or `{ "last_n": { "count": 30, "unit": "day" } }`. `windows`: up to 4 more, each adding `<measure>:<window>` columns.
- `compare` (`previous` or `previous_year`; not in `preview_query`) adds `<measure>:<compare>`: as many days of the earlier period. Use it for `this_month` and `ytd`; `windows` takes whole months. Keep existing comparisons.
- `filter`: `{ field, op, value }`, or `{ "all": [...] }` or `{ "any": [...] }`. Text: `is`, `is_not`, `contains`, `is_empty`; numbers: `eq`, `lt`, `gt`, `between`; dates: `before`, `after`, `between`, `within` (`{ "period": "this_year" }`); selects: `is_any_of` (a list).
- `sort`: `[{ field, dir }]`, `dir` `asc` or `desc`. `totals: true` adds a total row.

## Common errors

- `$.layout`, or a block not in the layout: place every block in `layout.rows` once.
- `$.blocks.<name>.query.source`: use a name from `sources`, not the dataset id.
- A `measures[0]` problem, "received string": a measure is an object, `{ "name": "n", "op": "count" }`.
- `limit` not recognized: there is none; sort a measure `desc`.
- A chart with no time column: give its query `time` with a `bucket`.
- A tile or series names a column the query doesn't answer: use a measure name, `<measure>:<window>` or `<measure>:<compare>`.
- A field or operator refused: take names and kinds from `describe_source`.
- `not_found` for a dataset: use the id from `list_data_sources`, not its name.

To change a draft, `read_dashboard`, then `update_dashboard` with `id`, `baseVersion` (the version you read) and the whole new `definition`; on a `conflict`, read it again.
