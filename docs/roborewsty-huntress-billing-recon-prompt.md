# RoboRewsty Prompt: Huntress Billing Reconciliation

## Goal

Build a Huntress billing reconciliation system. A technician opens an App Builder portal, sees a table of every managed organization where the Huntress seat count differs from the PSA-billed quantity by more than 5%, and can either sync the PSA to match Huntress or dismiss the discrepancy row.

---

## What To Build

### Workflow 1 — Reconciliation Data Fetch

**Name:** `Huntress Billing Reconciliation - Get Discrepancies`

**Trigger:** Generic trigger (called from App Builder via `runWorkflowSmart`)

**Steps:**

1. **Get all managed organizations** from Rewst using the `List Organizations` action. Collect each org's `id` and `name`.

2. **For each organization**, in parallel (use a With Items loop):

   a. **Get Huntress account data** — use the Huntress integration action to fetch the account or organization record for the managed org. Extract the agent/seat count (field: `agents_count` or equivalent from the Huntress API response).

   b. **Get PSA billing quantity** — query the PSA for the active agreement or contract line item that corresponds to Huntress. Extract the current billed quantity.
   
   > **Note:** The PSA integration and product/agreement name should be stored as Rewst org variables (`huntress_psa_product_name`, `huntress_psa_agreement_name`) so this works across customers without hardcoding.

3. **Calculate the discrepancy** for each org:
   - `difference = huntress_count - psa_quantity`
   - `percent_change = abs(difference / psa_quantity) * 100` (handle division by zero: if PSA quantity is 0 and Huntress count > 0, treat as 100% discrepancy)

4. **Filter** — only include orgs where `abs(percent_change) >= 5`.

5. **Return** a JSON array as the workflow output. Each item in the array:

```json
{
  "org_id": "rewst-org-id",
  "org_name": "Customer Org Name",
  "huntress_count": 42,
  "psa_quantity": 38,
  "difference": 4,
  "percent_change": 10.5,
  "psa_agreement_id": "abc123",
  "psa_line_item_id": "xyz456"
}
```

Include `psa_agreement_id` and `psa_line_item_id` in the output so Workflow 2 doesn't have to look them up again.

---

### Workflow 2 — Sync Single Org to PSA

**Name:** `Huntress Billing Reconciliation - Sync Org`

**Trigger:** Generic trigger (called from App Builder button click)

**Inputs:**
- `org_id` — the Rewst org ID
- `psa_agreement_id` — the PSA agreement ID
- `psa_line_item_id` — the PSA line item / product ID
- `new_quantity` — the Huntress seat count to sync to

**Steps:**

1. **Update the PSA line item quantity** — use the PSA integration's update action to set the quantity on the specified agreement line item to `new_quantity`.

2. **Return** a simple success/failure status object:

```json
{ "success": true, "org_id": "...", "synced_quantity": 42 }
```

---

### App Builder Page — Reconciliation Portal

**Layout:** Single-page App Builder HTML component. No sidebar needed (can be added to an existing sidebar app if the customer already has one).

**On page load:**

1. Show a loading skeleton / spinner.
2. Call `Workflow 1` via `runWorkflowSmart(workflowId)`.
3. Render the results table (see below).
4. If the result array is empty, show a green success banner: *"All organizations are in sync — no discrepancies found."*

**Table columns:**

| Organization | Huntress Seats | PSA Billed | Difference | % Change | Actions |
|---|---|---|---|---|---|
| Acme Corp | 42 | 38 | +4 | +10.5% | [Sync to PSA] [Ignore] |

- **% Change** column: color-code the cell. Over-billed (PSA > Huntress, negative difference) = orange. Under-billed (Huntress > PSA, positive difference) = red. Both are money problems but in opposite directions.
- **Difference** column: show with a `+` or `-` prefix and bold if magnitude is large (>20%).

**Actions per row:**

- **"Sync to PSA" button** — calls `Workflow 2` with the row's `org_id`, `psa_agreement_id`, `psa_line_item_id`, and `huntress_count` as `new_quantity`. On success: remove the row from the table and show a success toast `"Acme Corp synced — PSA updated to 42 seats"`. On error: show an error toast with the org name.
- **"Ignore" button** — removes the row from the table client-side only (no workflow call, no persistence). No confirmation needed. Show a brief info toast: `"Acme Corp dismissed for this session"`.

**Header area (above the table):**

- Title: *"Huntress Billing Reconciliation"*
- Subtitle: *"Showing X organizations with >5% discrepancy"* (update count as rows are dismissed/synced)
- A **"Refresh"** button that re-runs Workflow 1 and re-renders the table
- A **"Sync All"** button that calls Workflow 2 for every remaining row in sequence, with a progress indicator

---

## Business Logic Rules

- **5% threshold:** Only surface orgs where `abs((huntress_seats - psa_quantity) / psa_quantity) >= 0.05`. Orgs within 5% are considered reconciled and should not appear.
- **Zero PSA quantity edge case:** If PSA quantity is 0 but Huntress reports seats, treat as 100% under-billed (always surface these).
- **Zero Huntress seats:** If Huntress reports 0 seats for an org, flag it — either the integration is broken or the customer churned. Surface it with a "⚠ No Huntress data" label rather than running the % math.
- **Sync direction is always Huntress → PSA.** Huntress is the source of truth for seat counts. The PSA is what gets corrected. Never update Huntress from the PSA.
- **Ignore is session-only.** Dismissing a row does not persist. Next time the page loads or Refresh is clicked, the discrepancy will reappear if it hasn't been synced.

---

## Variables / Configuration Needed

These should be Rewst org variables set at the MSP (parent) level:

| Variable Name | Description | Example Value |
|---|---|---|
| `huntress_recon_workflow_id` | Workflow 1's Rewst workflow ID | `abc-123-...` |
| `huntress_sync_workflow_id` | Workflow 2's Rewst workflow ID | `def-456-...` |
| `huntress_psa_product_name` | Product name in PSA that maps to Huntress | `"Huntress EDR"` |
| `huntress_psa_agreement_type` | Agreement type to search within | `"Managed Services"` |

---

## PSA Integration Note

The specific PSA actions to use in Workflow 2 depend on which PSA is connected:

- **ConnectWise Manage:** Use `Update Agreement Addition` — find the addition by product name on the active agreement, update `quantity`.
- **HaloPSA:** Use `Update Recurring Invoice Line` or the contract item update endpoint.
- **Autotask:** Use `Update Contract Service` with the correct `unitQuantity`.

If the PSA is unknown at build time, build the sync step as a placeholder action and leave a comment noting which action to swap in per PSA.

---

## What Success Looks Like

A technician opens the portal, sees a table of orgs that need attention, clicks "Sync to PSA" for each one (or "Sync All"), and the PSA quantities are updated to match Huntress — all without leaving the portal or touching the PSA manually.

The whole flow from page open to synced should take under 2 minutes for a typical reconciliation run of 10–20 orgs.
