# Spec: Autotask Sync-Back Workflow (Autotask Billing Reconciliation "Approve" action)

## Why this doc exists

The Autotask Billing Reconciliation dashboard's reconciliation table has a
checkbox per service row and an "Approve (N)" bulk action, modeled on the
reference tool Acme sent (which has the same checkbox + Approve pattern,
syncing the approved quantity to their PSA). Chase confirmed (2026-08-10) that
**no Rewst workflow currently exists** to actually write an approved quantity
back into Autotask — so today, clicking Approve in the App Builder page opens
an informational panel (`handleApproveSelected()` in
`pages/autotask-billing-reconciliation.js`) explaining exactly what *would*
happen, without claiming anything was actually synced. Nothing is written to
Autotask yet.

This doc specifies what that workflow needs to do once Acme is ready to
build it, and what changes the App Builder page needs once it exists.

## What the workflow needs to do

1. **Accept a batch of approved corrections as input** — one Rewst workflow
   call, not one call per row, since a user can select and approve multiple
   rows at once. Suggested input shape:

   ```json
   {
     "items": [
       { "org_id": "...", "license_type": "Microsoft 365 Business Premium", "target_qty": 12 },
       { "org_id": "...", "license_type": "SentinelOne EDR", "target_qty": 8 }
     ]
   }
   ```

   `target_qty` is always the **vendor's** count (Sherweb `purchased_qty`, or
   the IT Glue-sourced count once that exists — see the sibling spec doc) —
   approving a row always means "make Autotask's invoiced quantity match what
   the vendor says," never the other direction. If Acme wants the reverse
   direction to be approvable too (correct the vendor/provisioning side
   instead of the billing side), that's a materially different action and
   should be a separate, explicitly-labeled control in the UI — don't
   overload one Approve button with two different meanings.

2. **Resolve `org_id` + `license_type` to the actual Autotask contract/
   billing line item to update.** This requires knowing (or looking up) which
   Autotask contract service maps to a given `license_type` string for that
   org — same kind of org/service resolution the existing reconciliation
   workflow already does for the read path (`compare_sku_billing`), so that
   logic may be reusable/adaptable rather than written from scratch.

3. **Update the Autotask contract service's billed quantity** to
   `target_qty`.

4. **Return a per-item result**, not just one pass/fail for the whole batch —
   e.g.:

   ```json
   {
     "results": [
       { "org_id": "...", "license_type": "...", "success": true },
       { "org_id": "...", "license_type": "...", "success": false, "error": "..." }
     ]
   }
   ```

   The App Builder page needs this to show the user which of their selected
   items actually succeeded, since a batch of 7 could partially fail (e.g.,
   one org's Autotask contract is in a state that blocks quantity changes).

## Trigger requirement

Per the existing "Brain workflow trigger" precedent in this codebase
(`pages/it-troubleshooting.js` and CLAUDE.md's writeup of it): a workflow that
an App Builder page needs to call on-demand needs its own **app-facing
trigger** (not a webhook/email/Teams trigger repurposed) — `rewst.runWorkflowSmart()`
auto-selects "the first enabled trigger with an org instance," which is unsafe
once a workflow has any other trigger. Whoever builds this workflow should
add a dedicated trigger for this purpose, and its trigger ID becomes a
required config constant in the App Builder page (same pattern as
`APP_TRIGGER_ID` in `pages/it-troubleshooting.js`).

## Safety / audit considerations (recommend discussing with Acme before building)

This action changes what a customer is billed. Consider, before shipping:

- Should the workflow log an audit trail (e.g., an Autotask note, or an entry
  in a tracked ticket) recording who approved the change and when, beyond
  whatever Autotask's own audit log captures on the contract service itself?
- Should there be a confirmation step *inside* the workflow (e.g., re-verify
  the vendor quantity hasn't changed since the App Builder page last loaded
  it) before writing, to avoid syncing a stale number if the underlying data
  changed between page-load and approval?
- Should certain outcomes be blocked from one-click approval — e.g., a
  `provisioning_gap` correction that would *reduce* what a customer is billed
  might warrant a different (more cautious) review path than a `billing_gap`
  correction that increases it.

None of these are answered by this doc — they're flagged so Acme can decide
before the workflow is built, not discovered after it's already syncing.

## What changes in the App Builder page once this workflow exists

`handleApproveSelected()` in `pages/autotask-billing-reconciliation.js`
currently only opens an informational drawer panel. Once the workflow and
its trigger exist:

1. Replace the informational panel's content with a real confirm step (keep
   showing the same "here's what will change" list — that part's good UX —
   but change the closing button from "Close" to "Confirm & Sync").
2. On confirm, call `rewst.runWorkflowWithTrigger(instanceId, triggerId, { items: selectedRows.map(r => ({ org_id: r.org_id, license_type: r.license_type, target_qty: r.vendorQty })) })`,
   resolving `instanceId`/`triggerId` via `rewst.getWorkflowTriggers()` the
   same way `pages/it-troubleshooting.js`'s `askBrain()` does — do not use
   `runWorkflowSmart()` for this call once a second trigger exists on the
   workflow.
3. On response, show per-item success/failure (toast + inline indicator per
   row), clear `selectedServiceKeys` for the succeeded items only, and
   trigger a `loadData()` refresh so the table reflects the corrected
   Autotask numbers on the next workflow run.
