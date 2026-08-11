# RoboRewsty Prompt: Expose Billing Reconciliation Output Fields

## Goal

A dashboard (App Builder app "Autotask Billing Reconciliation") needs to read this workflow's results via `getLastWorkflowExecution`. The workflow already computes everything needed in `CTX` — it just never publishes any of it as workflow-level Output. This is a **config-only change**: add 5 entries to the Output tab. Do not add, remove, or rewire any tasks, and do not change any task logic.

## Workflow To Edit

**Name:** `Billing Reconciliation - Work-In-Progress`
**Workflow ID:** `00000000-0000-0000-0000-000000000011`

## What To Do

Open the workflow's **Output** tab (currently empty) and add exactly these 5 fields. Each one is just a direct reference to the CTX variable of the same name — no transformation needed:

| Output field name | Value to map it to |
|---|---|
| `comparison_results` | the `comparison_results` context variable |
| `all_org_results` | the `all_org_results` context variable |
| `data_fetched_orgs` | the `data_fetched_orgs` context variable |
| `m365_csv_map` | the `m365_csv_map` context variable |
| `m365_scoped_orgs` | the `m365_scoped_orgs` context variable |

That's the whole change. All 5 variables are already populated by existing tasks (`compare_sku_billing`, `post_loop_convergence`, `run_per_org`'s per-org transition, `run_m365_subworkflow_2`) — nothing upstream needs to change.

## Constraints

- **Purely additive.** Do not touch `run_summary`, `create_run_ticket`, `upload_csv_to_ticket`, `upload_m365_csvs_to_ticket_2`, `send_run_summary_email`, or any other existing task. The monthly CSV-to-ticket and email behavior must keep working exactly as it does today.
- **Do not fix `list_rewst_orgs`'s hardcoded 2-org test list** as part of this change — that's a separate, known WIP item, out of scope here.
- **Do not fix `build_run_summary`'s miscounted in_sync/billing_gap/provisioning_gap fields** as part of this change — also a separate known bug, out of scope here. (The dashboard already computes its own correct rollup from `comparison_results` instead of relying on `run_summary`.)

## Verification

After adding the 5 Output fields, trigger one test run of the workflow and confirm the execution's Output contains all 5 keys, non-null, matching these shapes:

- `comparison_results` / `all_org_results` — JSON strings (arrays when parsed)
- `data_fetched_orgs` / `m365_csv_map` / `m365_scoped_orgs` — plain objects/arrays

Then confirm the "Autotask Billing Reconciliation" App Builder page shows real customer rows instead of the "workflow returned no recognizable data" error state.
