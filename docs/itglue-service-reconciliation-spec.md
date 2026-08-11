# Spec: IT Glue-Sourced Service Reconciliation (Autotask Billing Reconciliation)

## Why this doc exists

Acme sent a reference tool (a "Contract Reconciliation" screen from a
product called Gradient) as the target design for the Acme Billing
Reconciliation App Builder app. That reference tool reconciles **multiple
vendors** per customer — SentinelOne, RocketCyber, Pax8, Datto, Mailprotector,
etc. — each shown as its own "service" row.

Today, the "Billing Reconciliation - Work-In-Progress" workflow
(`00000000-0000-0000-0000-000000000011`) only reconciles **Sherweb** purchased
quantities against Autotask invoiced quantities, via `comparison_results`.
There is no data source in the workflow today for the other vendor types the
reference tool shows.

Chase confirmed (2026-08-10) that some of those other services should
reconcile against **IT Glue** configuration/asset counts instead of Sherweb —
i.e., the comparison source varies by service. This is a real workflow
change, not a config-only Output addition like the earlier `comparison_results`
exposure — it needs new task logic to query IT Glue and needs Acme to
define the mapping rules below before it can be built.

The App Builder page (`pages/autotask-billing-reconciliation.js`) already has
a `source` field on every service row (`buildServiceRows()`), hardcoded to
`'Sherweb'` today specifically so that once this data exists, it drops into
the same UI (expandable Account/Service table, Group By, checkboxes) with no
front-end changes required — only the data-shape change described below.

## What needs to be decided (Acme, before this can be built)

1. **Which IT Glue configuration types (or tags, or custom fields) correspond
   to which "service" name?** E.g., is "SentinelOne EDR" identified in IT Glue
   by a configuration type named "Endpoint Security," a specific manufacturer/
   model field, a tag, or something else? This mapping needs to be explicit
   per service — there's no way to infer it generically.
2. **What counts as one "unit" for that service?** For Sherweb licenses a unit
   is a purchased seat. For an IT Glue-sourced service, is a unit one
   configuration record? One "active" configuration (excluding
   decommissioned/archived)? Something else?
3. **Which services should be reconciled against IT Glue vs. left out
   entirely for now?** The reference tool's example list (SentinelOne,
   RocketCyber, Pax8, Network Device, Exchange Email Signatures, Datto SaaS
   Protection, Mailprotector) is illustrative, not necessarily Acme's real
   list — confirm the actual set of services and their data source before
   scoping the workflow change.

## Recommended data shape (once the above is answered)

Simplest integration path: add a `source` field directly onto
`comparison_results` rows rather than introducing a second Output field.
Existing Sherweb-based rows implicitly default to `source: 'Sherweb'` (the
page already treats a missing `source` this way); new IT Glue-based rows use
the same row shape with `source: 'IT Glue'` and the IT Glue unit count in
`purchased_qty`'s place:

```json
{
  "org_id": "...",
  "org_name": "...",
  "license_type": "SentinelOne EDR",
  "source": "IT Glue",
  "purchased_qty": 12,
  "invoiced_qty": 11,
  "outcome": "billing_gap"
}
```

This means the App Builder page needs only a one-line change
(`source: r.source || 'Sherweb'` in `buildServiceRows()`) once real rows with
a `source` field start arriving — no new Output field, no new parsing branch,
no UI changes.

## What NOT to do

Don't build a wholly separate Output field/array for IT Glue results and a
separate parsing path in the App Builder page — that doubles the maintenance
surface for no benefit, since the page's UI is source-agnostic already. Keep
IT Glue-sourced rows in the same `comparison_results` array, same shape, just
a different `source` value.
