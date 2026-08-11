# Customer Ops Portal — Phased Workflow Build Plan

Source material: `docs/roborewsty-customer-ops-portal-crate-analysis-prompt.md` (the ask), RR's Crate gap analysis + NinjaOne field-mapping plan, and two rounds of plan review that caught build-time gotchas (this is v3 — see "Revision History" at the bottom).

Every workflow below eventually plugs into `pages/customer-ops-portal.js` at the `// PHASE 2` comment matching its page — swap the mock array for `rewst.runWorkflowSmart(...)` once the workflow exists.

## Decisions Locked In

| Question | Decision |
|---|---|
| CSAT score on Tickets page | **Dropped.** Not building this — remove the CSAT stat card, don't scope a workflow for it. |
| "Pay Now" on Invoices page | Client uses **ConnectWise Flexipay**. Confirmed as the eventual mechanism, but explicitly **deferred** — not in Phase 2/3, revisit later. |
| Software Installation / Removal / New Device Setup Crates default to ImmyBot | **Not adopting ImmyBot.** Build these NinjaOne-native (script execution) instead of adapting the ImmyBot Crates. |
| VPN / Wi-Fi / DNS Service Catalog forms | **Ticket-to-manual-work.** No vendor API — these create a PSA ticket on the right board and route to a human, not an automated change. |
| Network sub-tab (Assets page) | **Deprioritized, no phase assigned.** No network monitoring tool exists yet — this is a tooling gap, not a workflow gap. Revisit once a tool (e.g. Auvik, or a vendor-native dashboard) is chosen. |
| Devices/BitLocker cache storage | **Org variable JSON blob**, not per-device NinjaOne custom fields (changed in v3 — see Phase 2a). |

## Build Standards (apply to every workflow below)

- **Trigger type is split by workflow role — don't use one rule for both:**
  - **On-demand portal-read workflows** (the ones an App Builder data table/chart calls directly — Tickets, Users, Invoices, Huntress) → **`Core - App Platform`**. This is what enables "Run Workflow on Load" / "Use Latest Workflow" / "Use Workflow Stream" in App Builder's data components; per Rewst's own docs it behaves the same as `Core - Always Pass` but is only selectable in Data Table/Chart contexts.
  - **Scheduled collection workflows** (Devices and BitLocker collectors, running on a timer independent of anyone viewing the portal) → **`Core - Cron Job`**. `Core - App Platform` will not fire on a schedule.
- **Per-page data-load method — decide explicitly, don't default blindly:**
  - **Devices & BitLocker** (cron-collected, org-variable-blob architecture — see Phase 2a): point the data table at the **cron collection workflow itself** using **"Use Latest Workflow."** The cron job's own declared Output *is* the assembled dataset, so there's no separate read workflow to build or to trigger at page load — the table just displays whatever the last scheduled run produced.
  - **Tickets, Users, Invoices, Huntress** (live PSA/Graph/Huntress reads, not cached): **"Run Workflow on Load."** These are fast enough as direct reads and the data needs to be current every time the page opens.
  - **Reports "Run Report" buttons**: these are user-initiated (button press), not a data table load, so the App Platform / load-method framing above doesn't directly apply. Verify against App Builder's button-to-workflow wiring docs at build time — flagged as a Phase 2c pre-build item below rather than assumed here.
- **Any fleet-wide per-device API call belongs in a cron/scheduled workflow, never in the page-load path.** If a workflow needs to call an action once per device across a real fleet (patch status, BitLocker status, etc.), assume "Run Workflow on Load" will be too slow for it and route it through the cron-collector-into-org-variable pattern instead (see Phase 2a).
- **Cache storage = one JSON blob per data source in a single org variable, assembled inside the cron workflow.** Not per-device NinjaOne custom fields (that still requires a per-device read call, defeating the point of caching) and not PSA tickets (not a key-value store). Namespace clearly: `devices_cache`, `bitlocker_cache`, and separately `report_last_run_<name>` for the Reports page's "last run" stamps.
- **Cold start:** the first time a cron-collected page is opened, before that workflow's first scheduled run has ever executed, "Use Latest Workflow" has nothing to show. **Manually trigger the Devices and BitLocker cron workflows once at deploy time** to seed a first execution, rather than discovering this gap after launch. Note this as a deployment step, not a workflow-build task.
- **Every table wired to a real workflow needs an explicit error state, not just a loading state.** When a page's mock array is swapped for `runWorkflowSmart(...)`, that page's render function needs a visible fallback (e.g. "Couldn't load device data — try refreshing") for when the workflow errors or times out.
- **Rewst-synced subworkflows should be shallow-cloned before being built on top of, not called directly.** A Rewst-side update to a synced subworkflow could silently change a production portal workflow's behavior. This applies to `[REWST - TASK] PSA-ConnectWise: List Ticket Data` (Tickets build) — same reasoning that already got `Ninja: Get Device Counts` removed from this plan entirely (see Phase 2a).

---

## Two-Person Build Split

The work splits cleanly along system ownership — one person owns NinjaOne + Huntress (endpoint/EDR), the other owns ConnectWise PSA + Microsoft 365/Graph (identity/PSA). This keeps each person mostly working in different Rewst integrations and different workflow sets, minimizing blocking dependencies between them. Both people will touch `pages/customer-ops-portal.js`, but in different page sections — coordinate merges on that file rather than expecting zero overlap.

| Track | Owns | Systems |
|---|---|---|
| **Track A — Endpoint & EDR** | Phase 2a in full (Devices, BitLocker, Huntress table/feed + isolation scoping); Phase 3d (Software Install/Removal); the NinjaOne-flavored half of Phase 3b (New Device Setup, Device Retirement/Wipe, Isolate Compromised Device); the BitLocker Compliance and Asset & Patch cards in Phase 2c; Network sub-tab + Huntress true-isolation backlog items | NinjaOne, Huntress |
| **Track B — PSA & Identity** | Phase 2b in full (Tickets, Users, Invoices); Phase 3a in full; the M365/PSA-flavored half of Phase 3b (Modify User Account, Email Alias/Dist Group, Shared Mailbox Request, License Assignment, Report Security Incident, Conditional Access Exception); Phase 3c in full; Phase 3e in full; the Ticket Summary, User Activity, Security/MFA, and Billing & Invoice cards in Phase 2c; Flexipay Pay Now backlog item | ConnectWise PSA, Microsoft 365 / Graph |

**Why the split lands this way:** Reports (Phase 2c) has no true joint work — each report card only depends on its own track's underlying data workflow, so it's split by card rather than requiring both people to collaborate on one page. The one item that could look ambiguous, **Isolate Compromised Device**, goes to Track A because the blocking dependency (confirming Huntress's real isolation endpoint) is squarely Track A's research to do — Track A builds both the Huntress sub-tab button and the matching Service Catalog form off the same resolved answer.

**One cross-track dependency:** Phase 3a's org-variable audit (see Phase 3 below) covers mostly M365/PSA variables (Track B's domain) but also touches NinjaOne-specific variables (`ninja_org_id`, `ninja_run_as_user`) needed by the User Onboarding Crate. Track B should own the audit but pull in Track A to confirm the NinjaOne-side variables.

**Suggested internal ordering per track** (each track can start immediately and run in parallel — see each phase below for full detail):

- **Track A:** Phase 2a pre-build checklist → Phase 2a build → Phase 3d → NinjaOne half of Phase 3b → Phase 2c's two report cards, whenever Phase 2a is done
- **Track B:** Phase 2b pre-build checklist → Phase 2b build → Phase 3a (with the org-variable audit) → PSA/M365 half of Phase 3b → Phase 3c → Phase 3e → Phase 2c's four report cards, whenever Phase 2b is done

---

## Phase 2a — NinjaOne Assets (Devices, BitLocker, Huntress) — Track A

Starting here because RR already produced exact field-to-action mappings for this group, and it's entirely self-contained (no PSA reconciliation logic needed).

**Pre-build checklist:**
- [ ] Verify the actual Huntress API endpoint for host isolation vs. incident resolution (see the Huntress row below) before building the "Isolate Host" button anywhere — this also blocks the Phase 3b "Isolate Compromised Device" catalog form.
- [ ] Plan to manually trigger the Devices and BitLocker cron workflows once at deploy time to seed their first execution (cold-start handling — see Build Standards).

**Architecture (v3 — revised from the previous review pass):** Devices and BitLocker each get **one cron workflow**, not two. The cron job does whatever per-device collection work it needs internally (this is fine on a schedule — nobody is waiting on it to render a page), assembles the full result set into a single JSON array, and declares that array as its own workflow **Output**. The App Builder data table points at that same cron workflow using **"Use Latest Workflow"** — no separate on-demand read workflow, no per-device API calls in the page-load path, and no NinjaOne custom field prerequisite (the earlier plan's custom-field approach is dropped — see the callout below).

| Build | Workflow(s) | Reuses | Effort |
|---|---|---|---|
| Devices table + stats | **One cron workflow.** `with_items` over `Get Last Logged On User For Device` and `List OS Patches by Device` per device, joined with `List Devices (Detailed)`, assembled into one JSON array, declared as Output. Stats row (total/servers/workstations/offline) derived in Jinja from that same array — no subworkflow call. | Nothing lifted wholesale — fresh build | Medium (simpler than the prior revision now that it's one workflow, but the per-device joins still take real Jinja work) |
| BitLocker table + stats | **One cron workflow.** PowerShell via `Run Script Or Built In Action` collects encryption status / recovery key / TPM presence per device, results assembled into one JSON array and declared as Output — **written to an org variable, not NinjaOne custom fields** (see callout below). | PowerShell logic adapted from the **"Document BitLocker Information"** Crate | Medium |
| Huntress agent table + alert feed | **One on-demand workflow** (`Core - App Platform`, "Run Workflow on Load" — not cron, this one stays live): `List agents` + `List incident reports`. **Handle pagination** — `List agents` is paginated; loop until no `next` cursor rather than assuming the first page is the complete list. **"Isolate Host" button: unconfirmed, do not build yet.** `Resolve an incident report` marks a Huntress incident resolved — it does **not** isolate a device at the network level. True isolation is a separate Huntress EDR capability that may or may not be exposed via the current Rewst Huntress integration actions. Verify the real endpoint first; if it isn't available, fall back to a PSA ticket flagged for manual isolation instead of a live action button. | Native Huntress integration actions — no Crate adaptation needed | Medium (table/feed) — isolation action is a separate, currently-unscoped item |

**Why org variable, not NinjaOne custom fields (this is the v3 change):** the prior revision had the collector write results to per-device NinjaOne custom fields, then a second on-demand workflow read them back via `List Custom Fields for Device`. The problem: that action takes a single device ID, so reading a full fleet's custom fields still means a `with_items` loop at *read* time — exactly the page-load slowness the caching pattern was supposed to eliminate. Writing the entire assembled dataset to one org variable instead means the "read" is just that one variable's value, already sitting there — and for Devices/BitLocker specifically, there's no separate read step at all once the data table points at the cron workflow via "Use Latest Workflow." This also removes the NinjaOne-custom-field-prerequisite checklist item from the previous plan version entirely — nothing needs to be pre-configured in NinjaOne before this build starts.

**`[PROD - TASK] Ninja: Get Device Counts` — still not used.** It calls `List Organizations` then iterates `List Devices` *per org* — built for MSP-wide billing reconciliation, wrong shape for a single client, and it's a Rewst-synced subworkflow so calling it directly risks a silent behavior change on a Rewst-side update. Stats are derived from the same per-run device array instead.

**Unlocks:** Assets page Devices, BitLocker, and Huntress sub-tabs go live (Huntress isolation action still pending its own scoping). Network sub-tab stays on mock data / deprioritized (backlog).

---

## Phase 2b — PSA-Sourced Core Pages — Track B

**Pre-build checklist:**
- [ ] Confirm SLA agreements are configured on the relevant ConnectWise PSA service board(s) — `slaStatus`/`slaExpiredDate` are null on every ticket if not, and the breach flag will silently never fire.
- [ ] Confirm whether the client's Microsoft tenant has **Entra ID P1** — determines the Users workflow's MFA field shape (see below).
- [ ] Confirm the ConnectWise **Finance Invoices** endpoint actually returns usable data for this client before treating Invoices as Low-Medium effort. Invoices in ConnectWise are generated from agreements, and whether they show up in `List Finance Invoices` depends on whether the client bills through ConnectWise's own billing module vs. exports to an external accounting system (QuickBooks, etc.). If billing happens outside ConnectWise, this endpoint may return nothing or partial data and the Invoices page needs a different data source entirely — confirm this before committing to an estimate, not after building against it.
- [ ] Define the **Users workflow output schema** as a pre-build artifact (not something to work out mid-build) — see the schema sketch below.

**Users workflow output schema (draft — confirm/adjust before building, don't invent ad hoc mid-build):**

| Field | Type | Null handling |
|---|---|---|
| `name` | string | Always present — use whichever source has it; if only PSA has the user, use the PSA display name |
| `email` | string | Always present if either source has it; `null` → portal renders "—" |
| `department` | string \| null | PSA-only field typically; `null` → "—" |
| `source` | enum: `"m365"` \| `"cw"` \| `"both"` | Always present — this is what tells the portal which fields to expect null |
| `license` | string \| null | `null` when `source == "cw"` (no M365 record) → portal renders "Unlicensed" or "—", not blank |
| `mfa` | string \| null | `null` when `source == "cw"` → portal renders "N/A" |
| `status` | enum: `"Active"` \| `"Disabled"` \| `"Sync Issue"` | `"Sync Issue"` when the two sources disagree (e.g. enabled in one, disabled/missing in the other) — this is the reconciliation flag, always present |
| `lastSignIn` | string \| null | `null` when `source == "cw"` → portal renders "—" |

The portal table (`pages/customer-ops-portal.js`) needs to check for `null` on every optional field and render a placeholder rather than blank/erroring — confirm this matches how the mock data's shape is already being read before wiring the real workflow in.

| Build | Workflow(s) | Reuses | Effort |
|---|---|---|---|
| Tickets table + stats (minus CSAT) | On-demand wrapper (`Core - App Platform`, "Run Workflow on Load") returning JSON | **Shallow-clone** `[REWST - TASK] PSA-ConnectWise: List Ticket Data` before building on it (it's Rewst-synced — don't call it directly, same reasoning as the Ninja subworkflow). Add SLA breach-flag computation from `slaStatus`/`slaExpiredDate`, contingent on the SLA pre-build check above. | Low-Medium |
| Users table + stats (M365 ↔ PSA reconciliation) | On-demand workflow (`Core - App Platform`, "Run Workflow on Load") returning the schema above. MFA field depth depends on the Entra P1 check — full enforcement-method breakdown needs P1 for some endpoints; without it, simplify to basic per-user MFA enabled/disabled. | Borrow the compare/reconcile logic pattern from "Sync AzureAD Account Information with ConnectWise PSA Contacts (V3)" (same shape as the Huntress billing reconciliation workflow already in this repo) — build fresh since the Crate writes to PSA and this needs to just return data | Medium-High, could push to High without P1 |
| Invoices table + stats (minus Pay Now) | On-demand workflow (`Core - App Platform`, "Run Workflow on Load") reading `List Finance Invoices` / `Get Invoice` / `List Agreements` | No Crate to adapt — contingent on the Finance Invoices pre-build check above | Low-Medium *if* the billing-module check passes; otherwise re-scope entirely |

**Unlocks:** Tickets, Users, and Invoices pages go live (Invoices without a working "Pay Now" button — link stays disabled/placeholder until the Flexipay build).

---

## Phase 2c — Reports Page — split by card, no joint work required

Do this after 2a + 2b, since every report card depends on a data workflow built in one of those phases. Each "Run Report" button is a thin wrapper: call the underlying data workflow, format/aggregate, stamp a "last run" timestamp in a namespaced org variable (`report_last_run_ticket_summary`, `report_last_run_bitlocker_compliance`, etc.).

**Pre-build checklist:**
- [ ] Confirm how a button-triggered workflow is actually wired in App Builder (button action settings vs. a data-table-style trigger) before assuming `Core - App Platform` applies the same way it does to the data tables above — this is a different invocation path and hasn't been verified yet.

| Report card | Track | Depends on | Adaptation needed |
|---|---|---|---|
| BitLocker Compliance | **A** | Phase 2a BitLocker cron workflow | Adapt "Document BitLocker Information" Crate's snapshot logic to format for portal display |
| Asset & Patch | **A** | Phase 2a Devices cron workflow | Net-new thin aggregation wrapper |
| Ticket Summary | **B** | Phase 2b Tickets workflow | Adapt "Export PSA Ticket Overview to CSV" Crate's aggregation logic to return portal-renderable output instead of a CSV attachment |
| User Activity | **B** | Phase 2b Users workflow | Net-new thin aggregation wrapper |
| Security / MFA | **B** | Phase 2b Users workflow | Adapt "Detailed MFA Enforcement Reporting" Crate the same way (scope follows the Entra P1 decision) |
| Billing & Invoice | **B** | Phase 2b Invoices workflow | Net-new thin aggregation wrapper |

**Unlocks:** Reports page fully live once both tracks finish their cards — no card requires the other track's work.

---

## Phase 3 — Service Catalog Forms (23 total)

### 3a — Full Crate matches (wire up as-is) — Track B
New User Onboarding, User Offboarding, Password Reset, MFA Enrollment/Reset. **4 forms.**

**Pre-build checklist:**
- [ ] **Audit org variable completeness for this client** before estimating this phase. These Crates carry real config dependencies (`ninja_org_id`, `ninja_run_as_user`, `primary_identity_provider`, `psa_default_board_id`, and more for Onboarding alone) — if they're not already set, "wiring up" the Crate is a configuration project, not a quick trigger connection. This is likely the single biggest hidden-effort item in the whole plan. Track B owns this audit; pull in Track A to confirm the NinjaOne-specific variables (`ninja_org_id`, `ninja_run_as_user`).

### 3b — Reusable building blocks (partial match, real subworkflows to lean on) — split by system
**Track A:** New Device Setup, Device Retirement / Wipe, **Isolate Compromised Device** (shares the same open Huntress isolation-endpoint question as Phase 2a — same underlying workflow, build once, covers both surfaces; don't scope this form until that question is resolved).

**Track B:** Modify User Account, Email Alias / Distribution Group, Shared Mailbox Request, License Assignment, Report Security Incident, Conditional Access Exception.

Each has at least one existing subworkflow or Crate covering part of the flow (group membership, M365 licensing, PSA config deactivation, NinjaOne device-move). Medium effort — assemble rather than invent.

### 3c — Ticket-routing builds (no vendor integration required) — Track B
Firewall Rule Request, Hardware Procurement, Printer / Peripheral Setup, VPN Access Request, Wi-Fi / SSID Change, DNS Record Change. **6 forms.**

**Pre-build checklist:**
- [ ] **Confirm or create the ConnectWise PSA service boards** each of these forms routes to (e.g. a "Network Requests" board, a "Hardware Procurement" board). Board IDs are client-specific config that may not exist yet — this is a ConnectWise admin step outside Rewst, same shape of prerequisite as the (now-removed) NinjaOne custom field step in Phase 2a. Capture the confirmed board IDs as org variables before building any of the 6 forms.

All 6 become the same shape once boards are confirmed: form → `[REWST - PROCESS] PSA: Create Ticket` on the right board. Fastest per-form build once the pattern is proven on the first one.

### 3d — NinjaOne-native builds (replacing the ImmyBot-dependent Crates) — Track A
Software Installation, Software Removal. **2 forms.** Script-execution based via NinjaOne's `Run Script Or Built In Action` — same action family as the Devices/BitLocker collection scripts in Phase 2a, so there's shared learning across these builds.

### 3e — Net-new Graph builds (no Crate, no existing subworkflow) — Track B
Teams Site / Channel Setup, SharePoint Permissions. **2 forms.** Straightforward Graph API calls, nothing pre-built to start from.

**Unlocks:** Service Catalog forms go from placeholder links to real, working requests — highest-visibility page to a non-technical end user, so 3a is worth shipping early (but see the org-variable audit note above before promising a date on it).

---

## Backlog (not phased yet)

- **"Pay Now" via ConnectWise Flexipay** (Track B, when picked up) — confirmed platform, explicitly deferred.
- **Network sub-tab data** (Track A, when picked up) — blocked on choosing a network monitoring tool.
- **Huntress true host isolation** (Track A) — needs its own scoping pass once the correct API endpoint is confirmed or ruled out.

---

## Suggested Build Order Summary

**Track A:** Phase 2a pre-build checklist → Phase 2a build (Devices → BitLocker → Huntress table/feed, isolation held back) → Phase 3d → Phase 3b's NinjaOne items (Isolate Compromised Device waits on the Huntress question) → Phase 2c's BitLocker Compliance / Asset & Patch cards → backlog items as their blockers clear.

**Track B:** Phase 2b pre-build checklist (SLA board, Entra P1, Finance Invoices check, Users output schema) → Phase 2b build (Tickets → Invoices → Users, Users last since it's the most novel build and depends on the P1 answer) → Phase 3a (after the org-variable audit) → Phase 3b's PSA/M365 items → Phase 3c (after PSA board confirmation) → Phase 3e → Phase 2c's four report cards → Flexipay backlog item whenever ready.

**Coordination point:** both tracks edit `pages/customer-ops-portal.js`. Different page sections, but agree on a merge cadence (e.g. each track works in its own branch, merges reviewed together) rather than both pushing directly to the same file concurrently.

---

## Revision History

- **v3 (this version):** split trigger-type rule into `Core - App Platform` (on-demand reads) vs. `Core - Cron Job` (scheduled collectors) — the previous version incorrectly implied one rule covered both; revised the Devices/BitLocker caching architecture to write a single JSON blob to an org variable per data source (was: per-device NinjaOne custom fields, which still required a `with_items` loop at read time — defeating the point of caching); collapsed Devices/BitLocker down to one cron workflow each, read via "Use Latest Workflow" rather than a separate on-demand read workflow; removed the NinjaOne-custom-field pre-build checklist item entirely (no longer needed under the org-variable approach); added a Finance Invoices billing-module confirmation to the Phase 2b checklist; added a draft Users workflow output schema (field names, types, null handling per source-combination) as a pre-build artifact; added a PSA board confirmation/creation checklist item to Phase 3c; added a shallow-clone note for the Tickets subworkflow; added Huntress pagination handling; added cold-start seeding guidance for the cron workflows; added the Two-Person Build Split section assigning every phase/item to Track A (NinjaOne/Huntress) or Track B (ConnectWise PSA/Microsoft 365).
- **v2:** incorporated a plan-review pass — Devices workflow moved to a scheduled-collect/cached-read pattern (was a single on-demand workflow with two fleet-wide `with_items` passes); removed `Ninja: Get Device Counts` as a building block; added pre-build checklists (NinjaOne custom fields, Huntress isolation endpoint, SLA board config, Entra P1); flagged Huntress "Isolate Host" as unconfirmed; locked in `Core - App Platform` as a (later split, see v3) required trigger type; locked in org variables (not PSA tickets) for "last run" timestamps; flagged Phase 3a's org-variable dependency; added the error/loading-state requirement to Build Standards.
- **v1:** initial phased plan from RR's Crate gap analysis + NinjaOne field-mapping plan.
