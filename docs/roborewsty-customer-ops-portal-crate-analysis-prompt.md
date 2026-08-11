# RoboRewsty Prompt: Crate Analysis for Customer Ops Portal

## Goal

Before we custom-build any workflows, analyze Rewst's pre-built Crate library against the data and actions the **Customer Ops Portal** needs. For every data point / action listed below, tell us:

- ✅ **Existing Crate covers this** — name the Crate/template and note any gaps between what it returns and what we need
- ⚠️ **Partial match** — name the Crate and exactly what's missing (extra fields, wrong trigger type, wrong PSA table, etc.)
- ❌ **No pre-built Crate** — needs a custom build

This analysis is the input to a phased workflow-build plan — we are not building anything yet. Don't recommend implementation details for custom builds here; just flag them as custom so we can scope them in the next pass.

## Context

The Customer Ops Portal is a Rewst App Builder HTML app (`customer-ops-portal-template.html` / `pages/customer-ops-portal.js` in this repo), built to match a customer-provided wireframe. Phase 1 (UI only, done) has six pages, all currently running on static mock data with no workflow calls. We now need to power each page with real data.

**Confirmed integrations:**
- **PSA:** ConnectWise PSA (tickets, contacts, billing/agreements — all three)
- **Identity/productivity:** Microsoft 365 (Graph)
- **EDR:** Huntress
- **RMM:** NinjaOne (device inventory, patch status, **and** BitLocker recovery key reporting)
- **Network monitoring:** none currently in place — see the Network sub-tab note below, this one isn't a Crate question yet

## Data Needs By Page

### 1. Tickets page

- **Table:** ticket #, subject, requester, priority, status, assignee, created date, SLA countdown / breach flag
- **Stats:** open count, in-progress count, resolved-this-week count, CSAT score
- **Source:** ConnectWise PSA (service tickets / service board)
- **Check for:** a Crate that lists PSA tickets with these fields, ideally with SLA and CSAT already surfaced (CSAT may come from a post-resolution survey feature in ConnectWise — flag if that's a separate data source)

### 2. Users page

- **Table:** name, email, department, source (M365-only / PSA-only / both), M365 license, MFA status, enabled/disabled, last sign-in, sync-status flag (e.g. "Sync Issue" when the two systems disagree)
- **Stats:** total users, M365 licensed count, PSA contact count, sync-issue count
- **Source:** Microsoft 365 (Graph) + ConnectWise PSA contacts, reconciled against each other
- **Check for:** a Crate for M365 user list w/ license & MFA status, a Crate for PSA contacts, and — most importantly — whether any existing Crate already does the *reconciliation* (merge + flag mismatches) rather than just listing each source separately. If there's a pattern similar to the Huntress billing reconciliation workflow already in this repo (`docs/roborewsty-huntress-billing-recon-prompt.md` — compares two sources and flags discrepancies), call that out as a reusable pattern even if it's not a literal Crate.

### 3. Assets → Devices sub-tab

- **Table:** device name, OS, assigned user, IP, status (online/offline/warning), last seen, patch compliance (current / N missing)
- **Stats:** total assets, server count, workstation count, offline count
- **Source:** NinjaOne
- **Check for:** a Crate for NinjaOne device inventory + patch status with these exact fields

### 4. Assets → BitLocker sub-tab

- **Table:** device, assigned user, OS, encryption status, recovery key escrow status, TPM presence, last checked
- **Stats:** total devices, encrypted count, not-encrypted count, key-escrowed count
- **Source:** NinjaOne
- **Check for:** a Crate for BitLocker recovery key status via NinjaOne specifically (not Intune/Entra — confirmed NinjaOne handles this for this stack)

### 5. Assets → Huntress sub-tab

- **Table:** hostname, OS, agent version, status (protected/incident/warning/update available), last check-in, incident count
- **Alert feed:** per-incident cards (title, affected host, timestamp, severity badge, suggested actions like "Isolate Host" / "Investigate" / "Dismiss")
- **Stats:** protected endpoint count, active incidents, threats resolved (30-day), outdated agent count
- **Source:** Huntress
- **Check for:** a Crate for Huntress agent status + incident feed. Note: a Huntress **billing** reconciliation workflow already exists in this repo (compares Huntress seat count to PSA-billed quantity) — that's a different data need (billing, not agent/incident status), so don't treat it as already covering this page, but do check if the same Huntress integration action set exposes incident/agent data we can reuse.

### 6. Assets → Network sub-tab

- **Table:** device name, type, IP, manufacturer, firmware version/status, online/offline, last seen
- **Source:** **none currently** — this MSP doesn't have a network monitoring tool in place yet.
- **What we need from RR instead of a Crate check:** don't spend time hunting for a network-monitoring Crate yet, since there's no data source to call. Just note this as a tooling gap, not a workflow gap, and flag it as **out of scope for the phased workflow plan** until a network monitoring tool is chosen. We'll either deprioritize this sub-tab, replace it with something else, or revisit once a tool is selected.

### 7. Invoices page

- **Table:** invoice #, description, issue date, due date, amount, status (paid/unpaid/overdue)
- **Stats:** outstanding balance, due-this-month total, paid-YTD total, next invoice card (amount + due date), "Pay Now" action
- **Source:** ConnectWise PSA billing module (agreements/invoices — same system as Tickets/Users, not a separate accounting tool)
- **Check for:** a Crate that lists PSA invoices/agreement billing history with these fields, and separately, whether there's a Crate or documented pattern for triggering a payment (ConnectWise's own payment portal / embedded payment link vs. a separate processor) — flag this as its own item since "Pay Now" is an action, not just a read

### 8. Reports page

- **Report cards:** Ticket Summary, User Activity, Security & Huntress, BitLocker Compliance, Asset & Patch, Billing & Invoice — each with a "Run Report" button and a "last run" timestamp
- **Table:** recent report runs (name, run by, date, period, status)
- **Source:** likely just re-aggregations of the data from pages 1–6 above, not a new data source
- **Check for:** whether any existing Crate already packages one of these as a "run and export/email a report" workflow (PDF/CSV export, scheduled or on-demand) that we could point "Run Report" at directly, vs. this just being a thin wrapper we build ourselves once the underlying data workflows exist

### 9. Service Catalog (23 request forms)

These are the intake forms on the Service Catalog page — currently placeholder links with no workflow behind them. For each, flag whether it's a common enough MSP automation that a Crate likely already exists (many of these are extremely standard):

**User Management:** New User Onboarding, User Offboarding, Password Reset, Modify User Account, MFA Enrollment / Reset

**Security:** Report Security Incident, Isolate Compromised Device, Firewall Rule Request, Conditional Access Exception

**Hardware & Devices:** New Device Setup, Device Retirement / Wipe, Hardware Procurement, Printer / Peripheral Setup

**Software & Licensing:** Software Installation, License Assignment, Software Removal

**Cloud & Microsoft 365:** Shared Mailbox Request, Teams Site / Channel Setup, SharePoint Permissions, Email Alias / Distribution Group

**Network:** VPN Access Request, Wi-Fi / SSID Change, DNS Record Change

> Note: unlike the Network *sub-tab* under Assets (no monitoring tool yet), these Network *forms* are action workflows (make a change via ConnectWise/NinjaOne/M365/firewall vendor APIs, or route to a ticket for manual work) — they don't depend on having network monitoring in place, so keep them in scope.

## What We Need Back

A gap-analysis list — one line per item above — with the ✅/⚠️/❌ verdict, the Crate name where applicable, and any open questions RR runs into (e.g. "which ConnectWise board/table is CSAT actually stored on"). Group the output by page, in the same order as this doc, so it's easy to turn directly into a phased build plan afterward.

## What Happens Next

Once this comes back, we'll turn the ❌ (and ⚠️) items into a phased workflow-build plan — Phase 2a wires up whatever Crates cover the ✅ items, Phase 2b is custom builds for the rest, roughly ordered by which page matters most first. After each workflow is live, we'll swap the matching mock-data array in `pages/customer-ops-portal.js` for a real `rewst.runWorkflowSmart(...)` call — those swap points are already marked with `// PHASE 2` comments in that file.
