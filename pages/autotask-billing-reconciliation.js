// ============================================================
// AUTOTASK BILLING RECONCILIATION
//
// Visualizes the output of the "Billing Reconciliation - Work-In-Progress"
// workflow — a different, Autotask-based reconciliation than the sibling
// "Billing Reconciliation" app in this repo (which is ConnectWise/Huntress-
// based, for a different customer). This one compares Sherweb purchased
// license quantities against Autotask invoiced contract-service quantities,
// per SKU per customer org, and separately pulls per-org M365 user/license
// detail (enriched with IT Glue contact type).
//
// ── DATA FLOW ──
// loadData() calls rewst.getLastWorkflowExecution(WORKFLOW_ID) and reads
// five Output fields. As of this writing the workflow's own Output list is
// EMPTY — someone needs to add these five fields in Rewst's workflow
// builder (Output tab) before this page will show real data. This is a
// pure config addition (no task/wiring changes) since every value already
// exists in CTX — each Output field just needs to reference the matching
// CTX variable of the same name (comparison_results, all_org_results,
// data_fetched_orgs, m365_csv_map, m365_scoped_orgs). See the project
// notes / chat for the exact field values to paste — deliberately not
// spelled out here using literal template-delimiter syntax, since Rewst's
// own templating pass processes this compiled file and a literal
// delimited expression in a comment has broken other apps in this repo
// before (see CLAUDE.md's Jinja2/HTML-component gotcha).
//
// Confirmed shapes (read directly from the workflow's task Jinja, not
// guessed):
//   comparison_results  : JSON STRING (tojson'd) of
//                         [{ org_id, org_name, license_type,
//                            purchased_qty, invoiced_qty, outcome }]
//                         outcome is one of: in_sync | billing_gap | provisioning_gap
//   all_org_results     : JSON STRING (tojson'd) of
//                         [{ org_id, org_name, outcome,
//                            sherweb_subscriptions, autotask_contract_service_units }]
//                         outcome here is one of: data_fetched | exception
//                         (this is a DIFFERENT outcome vocabulary than
//                         comparison_results — see the bug note below)
//   data_fetched_orgs   : plain array of
//                         [{ org_id, org_name, itglue_org_id, autotask_company_id }]
//                         — only orgs whose raw data fetch succeeded
//   m365_csv_map        : plain object, { [org_name]: "<csv text>" } — one
//                         CSV per org, columns: customer, displayName,
//                         userPrincipalName, several license flag columns
//                         ('X' or blank), assignedLicences, contact_type,
//                         plus one-hot contact-type columns
//   m365_scoped_orgs    : plain array of org_name strings — orgs that have
//                         BOTH billing-reconciliation data AND M365 data
//
// ── CONFIRMED BUG IN THE SOURCE WORKFLOW (not something this page can fix) ──
// The workflow's own "build_run_summary" task counts org_result.outcome
// against 'in_sync' / 'billing_gap' / 'provisioning_gap' / 'exception' —
// but org_result.outcome (from the "Fetch Org Billing Data" subworkflow)
// only ever holds 'data_fetched' or 'exception'. Those first three values
// live on the *comparison_results* rows (per license_type), never on
// org_result. So the workflow's own run_summary email under-reports —
// in_sync/billing_gap/provisioning_gap counts there are always 0. This
// page does NOT read run_summary for that reason; it computes its own
// per-org rollup client-side from comparison_results, which is correct.
//
// ── KNOWN WIP LIMITATION IN THE SOURCE WORKFLOW ──
// "list_rewst_orgs" is currently hardcoded to 2 test org IDs (visible in
// the uploaded bundle) rather than calling rewst.list_organizations for
// the full managed-org list — consistent with the workflow's own name,
// "Billing Reconciliation - Work-In-Progress". Until that's swapped for
// the real org list, this dashboard will only ever show those 2 orgs.
// ============================================================

registerPage('billing-recon', async function(container) {

  // ─────────────────────────────────────────────────────────
  //  WORKFLOW ID
  // ─────────────────────────────────────────────────────────
  const WORKFLOW_ID = '00000000-0000-0000-0000-000000000011';

  const OUTCOME_BADGE = {
    in_sync:         { color: 'success', label: 'In Sync' },
    billing_gap:     { color: 'error',   label: 'Billing Gap' },
    provisioning_gap:{ color: 'warning', label: 'Provisioning Gap' },
    exception:       { color: 'error',   label: 'Exception' },
    no_data:         { color: 'gray',    label: 'No SKU Matches' },
  };

  // ─────────────────────────────────────────────────────────
  //  LICENSE COST SETTINGS — per-license_type monthly $ cost, so unit-count
  //  discrepancies can be shown as estimated dollar impact. Same org-variable
  //  persistence pattern as RoadmapData in pages/roadmap.js: one JSON blob
  //  variable, load/save/_seed, cached variable record for the update
  //  mutation's id/category/cascade round-trip. Distinct variable name from
  //  the roadmap app's own variables — this app owns its own config.
  // ─────────────────────────────────────────────────────────
  const LICENSE_COST_VAR_NAME = 'acme_billing_recon_license_costs';
  const LICENSE_COST_VAR_CATEGORY = 'general';
  const LICENSE_COST_VAR_CASCADE = false;

  const LicenseCostSettings = {
    _cachedVar: null,
    data: {}, // { [license_type]: monthlyCostPerUnit }

    async load() {
      const myOrgId = rewst.orgId;
      const matches = await rewst.getOrgVariablesWithOrgByName(LICENSE_COST_VAR_NAME, myOrgId);
      const variable = matches.find(v => v.organization?.id === myOrgId) || null;

      if (!variable) {
        this.data = {};
        return this.data;
      }

      this._cachedVar = variable;
      this.data = this._parseValue(variable.value);
      return this.data;
    },

    async save(costs) {
      this.data = costs;
      let variable = this._cachedVar;

      if (!variable) {
        const myOrgId = rewst.orgId;
        const matches = await rewst.getOrgVariablesWithOrgByName(LICENSE_COST_VAR_NAME, myOrgId);
        variable = matches.find(v => v.organization?.id === myOrgId) || null;
        if (!variable) {
          return this._seed(costs);
        }
        this._cachedVar = variable;
      }

      const mutation = `
        mutation updateOrgVariablesFromBillingRecon($orgVariables: [OrgVariableUpdateInput!]!) {
          updateOrgVariables(orgVariables: $orgVariables) {
            id
            name
            value
            category
            cascade
            orgId
            updatedAt
          }
        }
      `;

      const input = {
        id: variable.id,
        name: variable.name,
        value: JSON.stringify(costs),
        category: variable.category,
        cascade: variable.cascade,
        orgId: variable.organization?.id || variable.orgId || rewst.orgId,
      };

      const result = await rewst._graphql(
        'updateOrgVariablesFromBillingRecon',
        mutation,
        { orgVariables: [input] }
      );

      if (result?.updateOrgVariables?.[0]) {
        this._cachedVar = result.updateOrgVariables[0];
      }

      return this._cachedVar;
    },

    async _seed(initialCosts = {}) {
      const mutation = `
        mutation createOrgVariableFromBillingRecon($orgVariable: OrgVariableCreateInput!) {
          createOrgVariable(orgVariable: $orgVariable) {
            id
            name
            value
            category
            cascade
            orgId
            createdAt
            updatedAt
          }
        }
      `;

      const input = {
        name: LICENSE_COST_VAR_NAME,
        value: JSON.stringify(initialCosts),
        category: LICENSE_COST_VAR_CATEGORY,
        cascade: LICENSE_COST_VAR_CASCADE,
        orgId: rewst.orgId,
      };

      const result = await rewst._graphql(
        'createOrgVariableFromBillingRecon',
        mutation,
        { orgVariable: input }
      );

      this._cachedVar = result?.createOrgVariable || null;
      return this._cachedVar;
    },

    _parseValue(value) {
      if (value && typeof value === 'object' && !Array.isArray(value)) return value;
      if (!value || value === 'null') return {};
      if (typeof value === 'string') {
        try {
          const parsed = JSON.parse(value);
          return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
        } catch (e) {
          console.warn('[AutotaskBillingRecon] failed to parse license cost settings', e, value);
          return {};
        }
      }
      return {};
    },

    // Monthly cost for one row's worth of discrepancy (purchased/invoiced
    // delta already computed by the caller) — returns null (not 0) when no
    // cost is configured for this license_type, so callers can distinguish
    // "$0 impact" from "we don't know the cost yet."
    costFor(licenseType, units) {
      const perUnit = this.data[licenseType];
      if (perUnit === undefined || perUnit === null || perUnit === '') return null;
      const n = parseFloat(perUnit);
      if (isNaN(n)) return null;
      return n * units;
    },

    hasAnyCost() {
      return Object.values(this.data).some(v => parseFloat(v) > 0);
    },
  };

  // ─────────────────────────────────────────────────────────
  //  STATE
  // ─────────────────────────────────────────────────────────
  let allOrgs = [];       // one entry per org: { org_id, org_name, status, licenseRows, m365Users, exceptionReason }
  let lastRunAt = null;
  let licenseTypeFilters = []; // set from the inline License Type multi-select — narrows to orgs with at least one matching SKU row; [] = no filter
  let statusQuickFilter = 'all'; // set by clicking a hero metric card — narrows to orgs with that overall status
  let trendRuns = null;   // null = not loaded yet; array once loadTrend() has fetched history
  let trendLoading = false;

  // Reconciliation table (Account/Service expandable rows) state.
  let groupBy = 'account';           // 'account' | 'license_type' — controls which dimension is the parent row
  let expandedGroups = new Set();    // parent-row keys (org_id, or license_type) currently expanded
  let selectedServiceKeys = new Set(); // "org_id::license_type" keys checked for the Approve action
  let reconSearchQuery = '';         // free-text filter over company/service names, scoped to this table only

  const STATUS_CARD_MAP = {
    total: 'all',
    in_sync: 'in_sync',
    billing_gap: 'billing_gap',
    provisioning_gap: 'provisioning_gap',
    exception: 'exception',
  };

  // ─────────────────────────────────────────────────────────
  //  UTILITIES
  // ─────────────────────────────────────────────────────────
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
    );
  }

  function num(v) {
    const n = parseFloat(v);
    return isNaN(n) ? 0 : n;
  }

  // The shared CSS only defines .badge-teal/.badge-success/.badge-warning/
  // .badge-error as classes — 'gray' only exists as CSS vars (--badge-gray-
  // text/--badge-gray-bg), used elsewhere in this codebase via inline style
  // rather than a class (see roadmap.js's BADGE_STYLES). Match that
  // convention here instead of referencing a nonexistent .badge-gray class.
  function badgeHtml(colorKey, label) {
    if (colorKey === 'gray') {
      return `<span class="badge" style="color: var(--badge-gray-text); background-color: var(--badge-gray-bg);">${esc(label)}</span>`;
    }
    return `<span class="badge badge-${colorKey}">${esc(label)}</span>`;
  }

  // Native `title="..."` attributes were the first attempt at the
  // methodology-tooltip icons below, but the native browser tooltip is
  // unreliable inside Rewst's srcdoc iframe (inconsistent delay, doesn't
  // work on touch, easy to miss) — confirmed live as "tips don't work."
  // Replaced with a real DOM popover: a single singleton element (same
  // "one shared popover, positioned per-anchor" pattern as roadmap.js's
  // _ensureCellEditPopover) shown on hover AND on click/focus (so it also
  // works for keyboard users and touch/tablet, neither of which reliably
  // trigger a hover state).
  let _infoTooltipEl = null;
  function _ensureInfoTooltip() {
    if (_infoTooltipEl) return _infoTooltipEl;
    const el = document.createElement('div');
    el.id = 'abr-info-tooltip';
    el.style.cssText = 'position:fixed; z-index:10000; max-width:280px; padding:10px 12px; background:#111827; color:#fff; font-size:12px; line-height:1.45; border-radius:8px; box-shadow:0 10px 30px rgba(0,0,0,0.4); pointer-events:none; display:none;';
    document.body.appendChild(el);
    _infoTooltipEl = el;
    return el;
  }

  function _hideInfoTooltip() {
    if (_infoTooltipEl) _infoTooltipEl.style.display = 'none';
  }

  function _showInfoTooltip(anchorEl, text) {
    const tip = _ensureInfoTooltip();
    tip.textContent = text;
    tip.style.display = 'block';
    tip.style.left = '-9999px';
    tip.style.top = '-9999px';
    requestAnimationFrame(() => {
      const rect = anchorEl.getBoundingClientRect();
      const tipRect = tip.getBoundingClientRect();
      let left = rect.right - tipRect.width;
      if (left < 8) left = 8;
      if (left + tipRect.width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - tipRect.width - 8);
      let top = rect.bottom + 8;
      if (top + tipRect.height > window.innerHeight - 8) top = rect.top - tipRect.height - 8;
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
    });
  }

  // Global dismiss: any click outside the anchor that opened the tooltip
  // closes it. Attached once at module load (not per-render) so repeated
  // renderMetrics() calls never stack duplicate listeners.
  document.addEventListener('click', () => _hideInfoTooltip());

  function attachInfoTooltip(anchorEl, text) {
    if (!text) return;
    anchorEl.removeAttribute('title'); // no native tooltip fallback — avoid a double/competing tooltip
    if (!anchorEl.hasAttribute('tabindex')) anchorEl.setAttribute('tabindex', '0');
    anchorEl.addEventListener('mouseenter', () => _showInfoTooltip(anchorEl, text));
    anchorEl.addEventListener('mouseleave', _hideInfoTooltip);
    anchorEl.addEventListener('focus', () => _showInfoTooltip(anchorEl, text));
    anchorEl.addEventListener('blur', _hideInfoTooltip);
    anchorEl.addEventListener('click', (e) => {
      e.stopPropagation(); // don't let the document-level dismiss listener immediately close what we're opening
      const isOpen = _infoTooltipEl && _infoTooltipEl.style.display === 'block';
      if (isOpen) _hideInfoTooltip();
      else _showInfoTooltip(anchorEl, text);
    });
  }

  function fmtDateTime(iso) {
    if (!iso) return null;
    const d = new Date(iso);
    if (isNaN(d.getTime())) return null;
    return d.toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  const _dollarFormatter = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtDollars(n) {
    return _dollarFormatter.format(n);
  }

  // The workflow tojson's some CTX values (comparison_results, all_org_results)
  // but not others (data_fetched_orgs, m365_csv_map, m365_scoped_orgs). Parse
  // defensively either way rather than assuming which shape Output actually
  // delivers — Rewst's own output serialization can also re-stringify nested
  // values depending on version.
  function safeParseArray(v) {
    if (Array.isArray(v)) return v;
    if (typeof v === 'string' && v.trim()) {
      try {
        const parsed = JSON.parse(v);
        return Array.isArray(parsed) ? parsed : [];
      } catch (e) {
        console.warn('[AutotaskBillingRecon] failed to parse expected array:', e, v.slice(0, 200));
        return [];
      }
    }
    return [];
  }

  function safeParseObject(v) {
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
    if (typeof v === 'string' && v.trim()) {
      try {
        const parsed = JSON.parse(v);
        return (parsed && typeof parsed === 'object') ? parsed : {};
      } catch (e) {
        console.warn('[AutotaskBillingRecon] failed to parse expected object:', e, v.slice(0, 200));
        return {};
      }
    }
    return v || {};
  }

  // Minimal RFC4180-ish CSV parser — same convention as the sibling
  // billing-reconciliation.js app's fallback parser.
  function parseCsv(text) {
    if (typeof text !== 'string' || !text.trim()) return [];
    const lines = text.replace(/\r\n/g, '\n').split('\n').filter(l => l.length > 0);
    if (lines.length === 0) return [];

    function parseLine(line) {
      const cells = [];
      let cur = '';
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQuotes) {
          if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
          else if (ch === '"') { inQuotes = false; }
          else { cur += ch; }
        } else {
          if (ch === '"') { inQuotes = true; }
          else if (ch === ',') { cells.push(cur); cur = ''; }
          else { cur += ch; }
        }
      }
      cells.push(cur);
      return cells;
    }

    const headers = parseLine(lines[0]);
    return lines.slice(1).map(line => {
      const cells = parseLine(line);
      const row = {};
      headers.forEach((h, i) => { row[h] = cells[i]; });
      return row;
    });
  }

  // License columns that are 'X'/blank flags in the M365 CSV — joined into
  // a single readable "Licenses" string per user for the detail table.
  const LICENSE_FLAG_COLUMNS = [
    'Microsoft_365_Business_Basic',
    'Microsoft_365_Business_Standard',
    'Microsoft_365_Business_Premium',
    'Microsoft_365_Apps_for_business',
    'Microsoft_365_Audio_Conferencing',
    'Microsoft_365_E3',
  ];

  function summarizeUserLicenses(user) {
    const flagged = LICENSE_FLAG_COLUMNS
      .filter(col => (user[col] || '').trim().toUpperCase() === 'X')
      .map(col => col.replace(/^Microsoft_365_/, '').replace(/_/g, ' '));
    // assignedLicences (extra, non-flagged) comes through as a stringified
    // list from the workflow's CSV export — best-effort surface as-is.
    if (user.assignedLicences && String(user.assignedLicences).trim() && String(user.assignedLicences).trim() !== '[]') {
      flagged.push(String(user.assignedLicences));
    }
    return flagged.length ? flagged.join(', ') : '—';
  }

  function hasAnyLicense(user) {
    return summarizeUserLicenses(user) !== '—';
  }

  // ─────────────────────────────────────────────────────────
  //  GHOST LICENSE DETECTION
  //
  // The M365 CSV already carries an IT Glue-derived contact_type per user
  // (enriched upstream, in the M365 subworkflow). Two contact_type values
  // indicate the license isn't tied to a valid, currently-billable person:
  //   - "Not in IT Glue"  — the upstream enrichment's own fallback default
  //                         when no IT Glue contact matched this user's
  //                         email at all (likely departed/never onboarded).
  //   - "Non Billable"    — a real IT Glue contact, but explicitly marked
  //                         non-billable (e.g. a shared mailbox, service
  //                         account, or someone the MSP isn't charging for).
  // A user in either bucket who still holds an assigned M365 license is
  // "ghost" spend — paying for a seat that isn't tied to active, billable
  // work. This is a read-only surfacing of data already being pulled; it
  // doesn't touch or judge any of the other 4 legitimate billable contact
  // types (MSP Remote, MSP Onsite, MSP Lite / Mobile Only, Block Hour,
  // Contact).
  // ─────────────────────────────────────────────────────────
  const GHOST_CONTACT_TYPES = ['Not in IT Glue', 'Non Billable'];

  function isGhostUser(user) {
    const ct = (user.contact_type || '').trim();
    return GHOST_CONTACT_TYPES.includes(ct) && hasAnyLicense(user);
  }

  function computeGhostUsers(m365Users) {
    return m365Users.filter(isGhostUser);
  }

  // Quantifies the discrepancies, not just how many customers have one —
  // "12 customers have a billing gap" doesn't tell you how big the problem
  // is. Summed across every license_type row, per the outcome direction:
  // billing_gap rows are purchased > invoiced (the MSP is under-billing —
  // customer bought more than they're being charged for); provisioning_gap
  // rows are invoiced > purchased (over-provisioned — billed for more than
  // actually purchased/assigned).
  function sumDiscrepancyUnits(orgs) {
    let underBilledUnits = 0;
    let overProvisionedUnits = 0;
    let underBilledDollars = 0;
    let overProvisionedDollars = 0;
    let hasUnknownCostRows = false;

    orgs.forEach(o => {
      o.licenseRows.forEach(r => {
        if (r.outcome === 'billing_gap') {
          const units = r.purchased_qty - r.invoiced_qty;
          underBilledUnits += units;
          const cost = LicenseCostSettings.costFor(r.license_type, units);
          if (cost === null) hasUnknownCostRows = true;
          else underBilledDollars += cost;
        } else if (r.outcome === 'provisioning_gap') {
          const units = r.invoiced_qty - r.purchased_qty;
          overProvisionedUnits += units;
          const cost = LicenseCostSettings.costFor(r.license_type, units);
          if (cost === null) hasUnknownCostRows = true;
          else overProvisionedDollars += cost;
        }
      });
    });

    return { underBilledUnits, overProvisionedUnits, underBilledDollars, overProvisionedDollars, hasUnknownCostRows };
  }

  // Per-org overall status, worst-case across that org's license rows,
  // computed client-side because the workflow's own run_summary is
  // miscomputed (see header note) — this is the correct source of truth.
  function computeOrgStatus(org) {
    if (org.licenseRows.some(r => r.outcome === 'billing_gap')) return 'billing_gap';
    if (org.licenseRows.some(r => r.outcome === 'provisioning_gap')) return 'provisioning_gap';
    if (org.licenseRows.length > 0) return 'in_sync';
    if (org.fetchOutcome === 'exception') return 'exception';
    return 'no_data';
  }

  // ─────────────────────────────────────────────────────────
  //  SHELL
  // ─────────────────────────────────────────────────────────
  container.innerHTML = `
    <div class="max-w-7xl mx-auto">

      <!-- LIST VIEW — all customers -->
      <div id="abr-list-view">
        <p id="abr-lastrun" class="text-xs text-rewst-gray dark:text-gray-500 mb-4"></p>

        <!-- Big $ stat tiles, modeled on the reference tool Acme sent
             (PROFIT USD / REVENUE USD header numbers). "Revenue Opportunity"
             = Billing Gap $ (you're paying the vendor for seats you're not
             billing the customer for — recoverable revenue). "Profit at
             Risk" = Provisioning Gap $ (you're currently billing the
             customer for seats they don't actually have provisioned — real
             $ on the books today, but exposure once corrected). Neither is
             unambiguously "good" or "bad" the way the reference tool's
             all-positive framing implies, so both carry a methodology
             tooltip rather than a plain unlabeled number. -->
        <div id="abr-dollar-header" class="flex items-start gap-10 mb-6 flex-wrap" style="display:none;">
          <div>
            <div class="flex items-center gap-1">
              <span class="text-xs font-semibold uppercase tracking-wide text-rewst-gray dark:text-gray-500">Revenue Opportunity</span>
              <span id="abr-revenue-info" class="material-icons" style="font-size:14px; opacity:0.5; cursor:help;">info_outline</span>
            </div>
            <div id="abr-revenue-value" class="text-3xl font-bold text-rewst-black dark:text-white mt-1">—</div>
            <div id="abr-revenue-subtitle" class="text-xs text-rewst-gray dark:text-gray-500 mt-1"></div>
          </div>
          <div>
            <div class="flex items-center gap-1">
              <span class="text-xs font-semibold uppercase tracking-wide text-rewst-gray dark:text-gray-500">Profit at Risk</span>
              <span id="abr-profit-info" class="material-icons" style="font-size:14px; opacity:0.5; cursor:help;">info_outline</span>
            </div>
            <div id="abr-profit-value" class="text-3xl font-bold text-rewst-black dark:text-white mt-1">—</div>
            <div id="abr-profit-subtitle" class="text-xs text-rewst-gray dark:text-gray-500 mt-1"></div>
          </div>
          <div id="abr-dollar-header-cta" style="display:none;">
            <button id="abr-dollar-header-settings-btn" class="btn-tertiary btn-sm">Set license costs to see $ impact</button>
          </div>
        </div>

        <div id="abr-picker-wrap" class="mb-6" style="max-width: 420px; display:none;">
          <label class="block text-sm font-medium text-rewst-black dark:text-white mb-2">Jump to a customer</label>
          <div id="abr-picker"></div>
        </div>

        <p id="abr-metrics-hint" class="flex items-center gap-1 text-xs text-rewst-gray dark:text-gray-500 mb-2" style="display:none;">
          <span class="material-icons" style="font-size:14px;">info_outline</span>
          Hover the <span class="material-icons" style="font-size:13px;">info_outline</span> on any card below to see exactly how it's calculated.
        </p>
        <!-- Two grids, not one — 7 cards into a single fixed column count
             always leaves either wrapped titles (too many columns) or a
             dangling empty cell on the last row (too few). Splitting into a
             4-card "reconciliation status" row and a 3-card "cost & risk"
             row means each grid's column count exactly matches its card
             count, so neither row ever has an orphaned gap. -->
        <div id="abr-metrics-primary" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-4" style="display:none;"></div>
        <div id="abr-metrics-secondary" class="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-6" style="display:none;"></div>

        <!-- Compact strip, not a boxed panel — third iteration after two
             rounds of "still don't like this" feedback. A .card container
             (bordered, padded, background) read as too heavy for what's
             just a reference key; this version is a thin single-line
             strip with subtle dividers, no border/background of its own. -->
        <div id="abr-legend" class="flex items-center flex-wrap gap-x-4 gap-y-2 mb-6 py-2 text-xs" style="display:none; border-top: 1px solid var(--rewst-light-gray); border-bottom: 1px solid var(--rewst-light-gray);">
          <span class="text-rewst-gray dark:text-gray-500 mr-1">Status key:</span>
          <div class="flex items-center gap-1.5"><span class="badge badge-success">In Sync</span><span class="text-rewst-gray dark:text-gray-400">purchased = invoiced</span></div>
          <span class="text-rewst-light-gray dark:text-gray-700">&#124;</span>
          <div class="flex items-center gap-1.5"><span class="badge badge-error">Billing Gap</span><span class="text-rewst-gray dark:text-gray-400">under-billed</span></div>
          <span class="text-rewst-light-gray dark:text-gray-700">&#124;</span>
          <div class="flex items-center gap-1.5"><span class="badge badge-warning">Provisioning Gap</span><span class="text-rewst-gray dark:text-gray-400">over-provisioned</span></div>
          <span class="text-rewst-light-gray dark:text-gray-700">&#124;</span>
          <div class="flex items-center gap-1.5"><span class="badge badge-error">Exception</span><span class="text-rewst-gray dark:text-gray-400">couldn't fetch data</span></div>
        </div>

        <div id="abr-trend-section" class="mb-6" style="display:none;">
          <div class="flex items-center gap-1">
            <button id="abr-trend-toggle" class="btn-tertiary btn-sm flex items-center gap-1">
              <span class="material-icons" style="font-size:16px;">show_chart</span>
              Show Reconciliation Trend
            </button>
            <span id="abr-trend-info-icon" class="material-icons" style="font-size:15px; opacity:0.45; cursor:help;">info_outline</span>
          </div>
          <div id="abr-trend-host" class="mt-3" style="display:none;"></div>
        </div>

        <div id="abr-host" class="abr-table-wrap"></div>
      </div>

      <!-- DETAIL VIEW — single customer, populated by showDetailView() -->
      <div id="abr-detail-view" style="display:none;"></div>

    </div>
  `;

  document.getElementById('abr-refresh-btn').addEventListener('click', () => loadData());
  setupReconciliationTableDelegation();

  // ─────────────────────────────────────────────────────────
  //  VIEW SWITCHING — clicking a customer navigates to a dedicated detail
  //  view (full width, its own tables) instead of a cramped side drawer.
  //  The Filters drawer is unaffected — it's still the generic side panel,
  //  just no longer used for customer detail.
  // ─────────────────────────────────────────────────────────
  const headerTitleEl = document.querySelector('#sticky-header h1');
  const headerSubtitleEl = document.querySelector('#sticky-header .header-subtitle');
  const DEFAULT_HEADER_TITLE = headerTitleEl ? headerTitleEl.textContent : 'Autotask Billing Reconciliation';
  const DEFAULT_HEADER_SUBTITLE = headerSubtitleEl ? headerSubtitleEl.textContent : '';
  let selectedOrgId = null; // org_id currently shown in the detail view, null when on the list view
  let pickerWidget = null; // the "Jump to a customer" autocomplete instance, set in renderPicker()

  function showListView() {
    selectedOrgId = null;
    document.getElementById('abr-list-view').style.display = 'block';
    document.getElementById('abr-detail-view').style.display = 'none';
    if (headerTitleEl) headerTitleEl.textContent = DEFAULT_HEADER_TITLE;
    if (headerSubtitleEl) headerSubtitleEl.textContent = DEFAULT_HEADER_SUBTITLE;
    // Otherwise the autocomplete keeps showing whichever customer was last
    // selected — confusing on the list view, which isn't scoped to them.
    if (pickerWidget && typeof pickerWidget.clear === 'function') pickerWidget.clear();
    window.scrollTo(0, 0);
  }

  function showDetailView(org) {
    selectedOrgId = org.org_id;
    renderDetailView(org);
    document.getElementById('abr-list-view').style.display = 'none';
    document.getElementById('abr-detail-view').style.display = 'block';
    if (headerTitleEl) headerTitleEl.textContent = org.org_name || 'Customer detail';
    if (headerSubtitleEl) headerSubtitleEl.textContent = 'Billing reconciliation detail for this customer';
    window.scrollTo(0, 0);
  }

  // ─────────────────────────────────────────────────────────
  //  LICENSE TYPE FILTER — was a side-drawer opened from a top-of-page
  //  header button; moved to live directly above the table itself (see
  //  renderLicenseTypeFilterControl, called from renderTableBody) per
  //  live feedback that a filter control belongs next to the grid it
  //  filters, not on a separate panel triggered from the header. Status
  //  and M365 data presence are still inline dropdown filters directly on
  //  the table (see buildTable) since those are single-value-per-row —
  //  License Type needs its own control because a customer can have
  //  multiple license_type rows with different outcomes, so it can't be a
  //  native table-column filter.
  // ─────────────────────────────────────────────────────────
  function getUniqueLicenseTypes() {
    return Array.from(new Set(
      allOrgs.flatMap(o => o.licenseRows.map(r => r.license_type)).filter(Boolean)
    )).sort();
  }

  function renderLicenseTypeFilterControl(host) {
    const uniqueLicenseTypes = getUniqueLicenseTypes();
    if (uniqueLicenseTypes.length === 0) return;

    const row = document.createElement('div');
    row.className = 'flex items-center gap-3 mb-3 flex-wrap';

    const label = document.createElement('span');
    label.className = 'text-sm font-medium text-rewst-black dark:text-white whitespace-nowrap';
    label.textContent = 'License type:';
    row.appendChild(label);

    // Multi-select, not a single dropdown — a customer's reconciliation
    // rows span multiple SKUs, and narrowing to "any of these SKUs" (not
    // just one at a time) is the actually-useful filter shape here.
    const multiWrap = document.createElement('div');
    multiWrap.style.minWidth = '280px';
    multiWrap.style.maxWidth = '480px';
    const multiSelect = RewstDOM.createMultiSelect(
      uniqueLicenseTypes.map(lt => ({ value: lt, label: lt })),
      {
        placeholder: 'All license types',
        defaultValues: licenseTypeFilters,
        onChange: (values) => {
          licenseTypeFilters = values;
          renderTableBody(allOrgs);
        },
      }
    );
    multiWrap.appendChild(multiSelect);
    row.appendChild(multiWrap);

    const hint = document.createElement('span');
    hint.className = 'text-xs text-rewst-gray dark:text-gray-500';
    hint.textContent = 'Narrows to customers with at least one reconciliation row for any selected SKU';
    row.appendChild(hint);

    host.appendChild(row);
  }

  // ─────────────────────────────────────────────────────────
  //  SETTINGS DRAWER — per-license_type monthly $ cost
  // ─────────────────────────────────────────────────────────
  function openSettingsDrawer() {
    document.getElementById('drawer-title').textContent = 'License Cost Settings';
    const body = document.getElementById('drawer-body');
    body.innerHTML = '';

    const intro = document.createElement('p');
    intro.className = 'text-sm text-rewst-gray dark:text-gray-400 mb-4';
    intro.textContent = 'Enter an estimated monthly cost per unit for each license type. This turns unit-count discrepancies into estimated dollar impact across the dashboard. Leave a field blank to skip $ estimates for that license.';
    body.appendChild(intro);

    const uniqueLicenseTypes = getUniqueLicenseTypes();

    if (uniqueLicenseTypes.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'text-sm text-rewst-gray dark:text-gray-400';
      empty.textContent = 'No license types available yet — load reconciliation data first.';
      body.appendChild(empty);
      window.openDrawer();
      return;
    }

    // Local draft — only committed to LicenseCostSettings (and persisted)
    // on Save, so navigating away without saving discards edits.
    const draft = { ...LicenseCostSettings.data };

    const form = document.createElement('div');
    form.className = 'space-y-3';

    uniqueLicenseTypes.forEach(lt => {
      const row = document.createElement('div');
      row.className = 'flex items-center justify-between gap-3';

      const rowLabel = document.createElement('label');
      rowLabel.className = 'text-sm text-rewst-black dark:text-white flex-1';
      rowLabel.textContent = lt;
      row.appendChild(rowLabel);

      const inputWrap = document.createElement('div');
      inputWrap.className = 'flex items-center gap-1';

      const dollarSign = document.createElement('span');
      dollarSign.className = 'text-sm text-rewst-gray dark:text-gray-400';
      dollarSign.textContent = '$';
      inputWrap.appendChild(dollarSign);

      const input = document.createElement('input');
      input.type = 'number';
      input.min = '0';
      input.step = '0.01';
      input.placeholder = '0.00';
      input.className = 'w-24 px-2 py-1 border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white rounded text-sm text-right focus:outline-none focus:ring-1 focus:ring-rewst-teal';
      input.value = (draft[lt] !== undefined && draft[lt] !== null) ? draft[lt] : '';
      input.addEventListener('input', () => {
        const v = input.value.trim();
        if (v === '') delete draft[lt];
        else draft[lt] = v;
      });
      inputWrap.appendChild(input);
      row.appendChild(inputWrap);

      form.appendChild(row);
    });

    body.appendChild(form);

    const saveRow = document.createElement('div');
    saveRow.className = 'flex items-center gap-2 mt-6';
    const saveBtn = document.createElement('button');
    saveBtn.className = 'btn-primary btn-sm';
    saveBtn.textContent = 'Save';
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving…';
      try {
        await LicenseCostSettings.save(draft);
        RewstDOM.showSuccess('License costs saved');
        renderMetrics(allOrgs);
        renderTableBody(allOrgs);
        window.closeDrawer();
      } catch (err) {
        console.error('[AutotaskBillingRecon] failed to save license costs', err);
        RewstDOM.showError('Failed to save license costs — see console for details');
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save';
      }
    });
    saveRow.appendChild(saveBtn);
    body.appendChild(saveRow);

    window.openDrawer();
  }

  document.getElementById('abr-settings-btn').addEventListener('click', () => openSettingsDrawer());
  document.getElementById('abr-dollar-header-settings-btn').addEventListener('click', () => openSettingsDrawer());

  // ─────────────────────────────────────────────────────────
  //  CUSTOMER PICKER — jump straight to one customer's detail drawer
  // ─────────────────────────────────────────────────────────
  function renderPicker(orgs) {
    const wrap = document.getElementById('abr-picker-wrap');
    const host = document.getElementById('abr-picker');
    host.innerHTML = '';
    pickerWidget = null;

    if (orgs.length === 0) {
      wrap.style.display = 'none';
      return;
    }
    wrap.style.display = 'block';

    const autocomplete = RewstDOM.createAutocomplete(orgs, {
      labelKey: 'org_name',
      valueKey: 'org_id',
      placeholder: 'Search customers…',
      showClearButton: true,
      maxResults: 10,
      onSelect: (item) => {
        const org = allOrgs.find(o => o.org_id === item.org_id);
        if (org) openOrgDetail(org);
      },
    });
    pickerWidget = autocomplete; // exposes .clear() — used by showListView() to reset the field on back-navigation
    host.appendChild(autocomplete);
  }

  // ─────────────────────────────────────────────────────────
  //  METRICS
  // ─────────────────────────────────────────────────────────
  function renderMetrics(orgs) {
    // Two hosts, not one — see the template comment above #abr-metrics-primary
    // for why 7 cards get split into a 4-card row + a 3-card row instead of
    // one grid sized to fit them all.
    const primaryHost = document.getElementById('abr-metrics-primary');
    const secondaryHost = document.getElementById('abr-metrics-secondary');
    primaryHost.innerHTML = '';
    secondaryHost.innerHTML = '';
    primaryHost.style.display = 'grid';
    secondaryHost.style.display = 'grid';
    document.getElementById('abr-metrics-hint').style.display = 'flex';

    const total = orgs.length;
    const inSync = orgs.filter(o => o.status === 'in_sync').length;
    const billingGap = orgs.filter(o => o.status === 'billing_gap').length;
    const provisioningGap = orgs.filter(o => o.status === 'provisioning_gap').length;
    const exceptions = orgs.filter(o => o.status === 'exception').length;
    const { underBilledUnits, overProvisionedUnits, underBilledDollars, overProvisionedDollars, hasUnknownCostRows } = sumDiscrepancyUnits(orgs);
    const costsConfigured = LicenseCostSettings.hasAnyCost();
    const ghostUserCount = orgs.reduce((sum, o) => sum + o.ghostUsers.length, 0);
    const ghostOrgCount = orgs.filter(o => o.ghostUsers.length > 0).length;

    // Unit-based only — the $ framing for these two now lives exclusively
    // in the Revenue Opportunity / Profit at Risk header tiles (see
    // renderDollarHeader) so the number isn't shown twice in two different
    // places on the same page.
    const unitLabel = (n) => `${n} license unit${n === 1 ? '' : 's'}`;
    const gapSubtitle = (count, units, verb) => {
      if (count === 0) return `no ${verb} customers`;
      return `${unitLabel(units)} ${verb}`;
    };

    // Every card ships a `tooltip` explaining exactly how its number is
    // computed and which upstream field(s) it reads — surfaced via a small
    // (i) icon on the card (see the forEach below) so anyone looking at
    // this page, not just whoever built it, can see where a number comes
    // from without asking.
    const cards = [
      {
        group: 'primary',
        key: 'total', title: 'Total Customers', value: total,
        subtitle: 'orgs in the last run — click to clear filter', icon: 'business', color: 'teal', cardClass: 'card-accent-teal',
        tooltip: 'Count of distinct customer orgs seen in the workflow\'s last run — from the all_org_results and data_fetched_orgs Output fields (every org the workflow attempted to process, whether it succeeded or hit an exception).',
      },
      {
        group: 'primary',
        key: 'in_sync', title: 'In Sync', value: inSync,
        subtitle: 'purchased = invoiced', icon: 'check_circle', color: 'success', cardClass: 'card-accent-success',
        tooltip: 'Customers where every reconciled license type has Sherweb purchased_qty exactly equal to Autotask invoiced_qty, per the comparison_results Output field. A customer needs at least one comparison row to count as In Sync — customers with zero SKU matches show under "No SKU Matches" instead.',
      },
      {
        group: 'primary',
        key: 'billing_gap', title: 'Billing Gaps', value: billingGap,
        subtitle: gapSubtitle(billingGap, underBilledUnits, 'under-billed'), icon: 'trending_up', color: 'error', cardClass: 'card-accent-error',
        tooltip: 'Customers with at least one license type where Sherweb purchased_qty > Autotask invoiced_qty — you\'re paying Sherweb for more seats than you\'re billing this customer for. Unit total sums (purchased − invoiced) across every billing_gap row in comparison_results. See the Revenue Opportunity tile above for the $ estimate.',
      },
      {
        group: 'primary',
        key: 'provisioning_gap', title: 'Provisioning Gaps', value: provisioningGap,
        subtitle: gapSubtitle(provisioningGap, overProvisionedUnits, 'over-provisioned'), icon: 'trending_down', color: 'warning', cardClass: 'card-accent-warning',
        tooltip: 'Customers with at least one license type where Autotask invoiced_qty > Sherweb purchased_qty — you\'re billing this customer for more than they\'ve actually purchased. Unit total sums (invoiced − purchased) across every provisioning_gap row in comparison_results. See the Profit at Risk tile above for the $ estimate.',
      },
      {
        group: 'secondary',
        key: 'exception', title: 'Exceptions', value: exceptions,
        subtitle: 'missing integration IDs', icon: 'error_outline', color: 'error', cardClass: 'card-accent-error',
        tooltip: 'Customers where the workflow could not fetch billing data at all this run — all_org_results shows outcome "exception", almost always because that org is missing an IT Glue, Autotask, or Sherweb integration ID (see the customer\'s detail page for exactly which ones).',
      },
      {
        group: 'secondary',
        key: 'ghost', title: 'Possible License Waste', value: ghostUserCount,
        subtitle: ghostUserCount > 0 ? `across ${ghostOrgCount} customer${ghostOrgCount === 1 ? '' : 's'}` : 'no flagged users found',
        icon: 'block', color: ghostUserCount > 0 ? 'warning' : 'success', cardClass: ghostUserCount > 0 ? 'card-accent-warning' : 'card-accent-success',
        tooltip: 'M365 users holding at least one assigned license whose IT Glue contact type is "Not in IT Glue" (no matching IT Glue contact found — often a departed or never-offboarded account) or "Non Billable" (a real contact explicitly marked not billable, e.g. a shared mailbox or service account). Likely-wasted license spend not tied to active billable work. See a customer\'s detail page for the specific users.',
      },
    ];

    // Cards are actionable. Status cards filter the table below (clicking
    // the active card again, or "Total Customers", clears it back to
    // 'all') — a separate quick-filter from the table's own inline Status
    // dropdown and the License Type filter; all three combine (AND) in
    // renderTableBody. The Ghost card isn't filterable (no matching table
    // column) — it just links out to a customer's detail page, so it's
    // click-inert except for its info tooltip. (The former Impact card was
    // removed — its $ figure now lives in the Revenue Opportunity/Profit at
    // Risk header tiles, see renderDollarHeader.)
    cards.forEach(c => {
      const host = c.group === 'primary' ? primaryHost : secondaryHost;
      const cardStatus = STATUS_CARD_MAP[c.key]; // undefined for 'ghost'
      const isActive = cardStatus && statusQuickFilter === cardStatus && cardStatus !== 'all';
      const card = RewstDOM.createMetricCard({
        title: c.title,
        value: String(c.value),
        subtitle: c.subtitle,
        icon: c.icon,
        color: c.color,
        cardClass: c.cardClass,
        solidBackground: false,
      });

      // Methodology tooltip — a small (i) icon in the corner, independent
      // of whatever the card's own click behavior is. attachInfoTooltip's
      // own click handler already stopPropagation()s, so hovering/clicking
      // it never triggers the card's filter/drawer action.
      card.style.position = 'relative';
      const infoIcon = document.createElement('span');
      infoIcon.className = 'material-icons';
      infoIcon.textContent = 'info_outline';
      infoIcon.style.cssText = 'position:absolute; top:10px; right:10px; font-size:16px; opacity:0.45; cursor:help;';
      infoIcon.addEventListener('mouseenter', () => { infoIcon.style.opacity = '0.85'; });
      infoIcon.addEventListener('mouseleave', () => { infoIcon.style.opacity = '0.45'; });
      attachInfoTooltip(infoIcon, c.tooltip);
      card.appendChild(infoIcon);

      if (c.key === 'ghost') {
        host.appendChild(card);
        return;
      }

      card.classList.add('cursor-pointer', 'transition-shadow', 'hover:shadow-lg');

      card.title = cardStatus === 'all'
        ? 'Click to clear the status filter'
        : `Click to filter the table to "${c.title}"`;
      if (isActive) {
        card.style.outline = `2px solid var(--rewst-${c.color})`;
        card.style.outlineOffset = '2px';
      }

      card.addEventListener('click', () => {
        statusQuickFilter = (statusQuickFilter === cardStatus || cardStatus === 'all') ? 'all' : cardStatus;
        renderMetrics(allOrgs);
        renderTableBody(allOrgs);
        document.getElementById('abr-host').scrollIntoView({ behavior: 'smooth', block: 'start' });
      });

      host.appendChild(card);
    });

    renderDollarHeader(orgs, { underBilledDollars, overProvisionedDollars, hasUnknownCostRows, costsConfigured });
  }

  // Revenue Opportunity / Profit at Risk — big $ stat tiles above the fold,
  // modeled on the reference tool Acme sent. Deliberately not colored as
  // simple "good news" green arrows the way the reference tool's own
  // Profit/Revenue header is — see the template comment above
  // #abr-dollar-header for why that framing doesn't transfer cleanly to a
  // reconciliation dashboard (an increase in either number is *more*
  // discrepancy, not more money made).
  function renderDollarHeader(orgs, { underBilledDollars, overProvisionedDollars, hasUnknownCostRows, costsConfigured }) {
    const wrap = document.getElementById('abr-dollar-header');
    const cta = document.getElementById('abr-dollar-header-cta');
    const revenueValueEl = document.getElementById('abr-revenue-value');
    const revenueSubtitleEl = document.getElementById('abr-revenue-subtitle');
    const profitValueEl = document.getElementById('abr-profit-value');
    const profitSubtitleEl = document.getElementById('abr-profit-subtitle');

    wrap.style.display = 'flex';

    const billingGapOrgCount = orgs.filter(o => o.status === 'billing_gap').length;
    const provisioningGapOrgCount = orgs.filter(o => o.status === 'provisioning_gap').length;

    if (!costsConfigured) {
      revenueValueEl.textContent = '—';
      profitValueEl.textContent = '—';
      revenueSubtitleEl.textContent = 'no license costs configured yet';
      profitSubtitleEl.textContent = 'no license costs configured yet';
      cta.style.display = 'block';
    } else {
      revenueValueEl.textContent = fmtDollars(underBilledDollars);
      profitValueEl.textContent = fmtDollars(overProvisionedDollars);
      revenueSubtitleEl.textContent = billingGapOrgCount > 0
        ? `across ${billingGapOrgCount} customer${billingGapOrgCount === 1 ? '' : 's'}${hasUnknownCostRows ? ' — some SKUs uncosted' : ''}`
        : 'no billing gaps this run';
      profitSubtitleEl.textContent = provisioningGapOrgCount > 0
        ? `across ${provisioningGapOrgCount} customer${provisioningGapOrgCount === 1 ? '' : 's'}${hasUnknownCostRows ? ' — some SKUs uncosted' : ''}`
        : 'no provisioning gaps this run';
      cta.style.display = 'none';
    }

    attachInfoTooltip(
      document.getElementById('abr-revenue-info'),
      'Sum of (Sherweb purchased_qty − Autotask invoiced_qty) × your configured monthly cost-per-unit, across every Billing Gap row in comparison_results. This is money you\'re currently paying the vendor for that you\'re not billing the customer for — recoverable by raising the customer\'s invoiced quantity to match. Requires license costs to be set (Settings button).'
    );
    attachInfoTooltip(
      document.getElementById('abr-profit-info'),
      'Sum of (Autotask invoiced_qty − Sherweb purchased_qty) × your configured monthly cost-per-unit, across every Provisioning Gap row in comparison_results. This is money you\'re currently billing the customer for that isn\'t backed by an actual purchased/provisioned seat — real revenue today, but exposure once the customer notices or the discrepancy is corrected. Requires license costs to be set (Settings button).'
    );
  }

  // ─────────────────────────────────────────────────────────
  //  RECONCILIATION TABLE — expandable Account/Service rows
  //
  // Modeled directly on the reference tool Acme sent: parent rows are
  // either accounts or license types (toggled via Group By), expanding to
  // reveal per-service rows with PSA count / Vendor count / Change / $
  // impact, a checkbox per row, and an Approve bulk action. This can't be
  // built on RewstDOM.createTable — that component is a flat table with no
  // concept of a parent row expanding into child rows — so it's hand-rolled
  // HTML/DOM here, same "the shared library doesn't fit, build it directly"
  // precedent as the kanban/date-picker work in pages/roadmap.js.
  //
  // "Source" is hardcoded to 'Sherweb' on every row today because that's
  // the only vendor this workflow currently reconciles against Autotask.
  // The field exists so that if/when the workflow is extended to also pull
  // IT Glue-sourced configuration counts for non-Sherweb services (RMM/
  // security tools — see docs/itglue-service-reconciliation-spec.md),
  // those rows drop into this same table with no UI changes needed.
  // ─────────────────────────────────────────────────────────
  const LABEL_TO_COLOR = Object.fromEntries(Object.values(OUTCOME_BADGE).map(o => [o.label, o.color]));
  const STATUS_SORT_RANK = { billing_gap: 1, provisioning_gap: 2, exception: 3, no_data: 4, in_sync: 5 };

  // Flattens every org's licenseRows into one row per (org, license_type) —
  // the unit of approval/selection. change = purchased − invoiced: positive
  // means the vendor has more than what's billed (billing_gap — recoverable
  // revenue); negative means more is billed than the vendor shows
  // (provisioning_gap — billed exposure).
  function buildServiceRows(orgs) {
    const rows = [];
    orgs.forEach(org => {
      org.licenseRows.forEach(r => {
        const change = r.purchased_qty - r.invoiced_qty;
        const units = Math.abs(change);
        const dollarImpact = units > 0 ? LicenseCostSettings.costFor(r.license_type, units) : 0;
        rows.push({
          key: `${org.org_id}::${r.license_type}`,
          org_id: org.org_id,
          org_name: org.org_name,
          license_type: r.license_type,
          source: 'Sherweb',
          psaQty: r.invoiced_qty,
          vendorQty: r.purchased_qty,
          change,
          outcome: r.outcome,
          dollarImpact, // null = no cost configured for this license_type; 0 = in-sync; number = $ impact
          isNew: !!r.isNew,
        });
      });
    });
    return rows;
  }

  // Groups service rows by the current groupBy dimension. When grouping by
  // account, every org gets a group — even ones with zero service rows
  // (exception/no-data orgs) — so they still appear in the table, matching
  // the old flat table's "every org gets a row" guarantee. When grouping by
  // license_type there's no natural "empty" bucket for a zero-row org, so
  // those orgs are simply absent from this view (see the footer note added
  // by the caller).
  function groupServiceRows(serviceRows, orgs) {
    const groups = new Map();

    if (groupBy === 'account') {
      orgs.forEach(org => {
        groups.set(org.org_id, { key: org.org_id, label: org.org_name, org, rows: [] });
      });
      serviceRows.forEach(r => {
        const g = groups.get(r.org_id);
        if (g) g.rows.push(r);
      });
    } else {
      serviceRows.forEach(r => {
        if (!groups.has(r.license_type)) {
          groups.set(r.license_type, { key: r.license_type, label: r.license_type, org: null, rows: [] });
        }
        groups.get(r.license_type).rows.push(r);
      });
    }

    return Array.from(groups.values());
  }

  // Sums a group's dollar impact while tracking whether any contributing
  // row was uncosted (dollarImpact === null) — same "don't silently treat
  // unknown as zero" convention as sumDiscrepancyUnits's hasUnknownCostRows.
  function sumGroupDollars(rows) {
    let total = 0;
    let hasUnknown = false;
    rows.forEach(r => {
      if (r.dollarImpact === null) {
        if (Math.abs(r.change) > 0) hasUnknown = true;
      } else {
        total += r.dollarImpact;
      }
    });
    return { total, hasUnknown };
  }

  function groupAggregate(g) {
    const psaQty = g.rows.reduce((s, r) => s + r.psaQty, 0);
    const vendorQty = g.rows.reduce((s, r) => s + r.vendorQty, 0);
    const change = g.rows.reduce((s, r) => s + r.change, 0);
    const { total: dollarImpact, hasUnknown: hasUnknownCost } = sumGroupDollars(g.rows);
    const sources = new Set(g.rows.map(r => r.source));
    const hasNewGap = g.rows.some(r => r.isNew);

    let status;
    if (groupBy === 'account' && g.org) {
      status = g.org.status; // already computed worst-case, covers exception/no_data too
    } else if (g.rows.some(r => r.outcome === 'billing_gap')) {
      status = 'billing_gap';
    } else if (g.rows.some(r => r.outcome === 'provisioning_gap')) {
      status = 'provisioning_gap';
    } else if (g.rows.length > 0) {
      status = 'in_sync';
    } else {
      status = 'no_data';
    }

    return { psaQty, vendorQty, change, dollarImpact, hasUnknownCost, sources, hasNewGap, status };
  }

  function checkboxStateForGroup(g) {
    const total = g.rows.length;
    const selected = g.rows.filter(r => selectedServiceKeys.has(r.key)).length;
    return { checked: total > 0 && selected === total, indeterminate: selected > 0 && selected < total };
  }

  // Recomputes the group from source data rather than reading the DOM —
  // simpler and more robust than an attribute-selector lookup keyed off a
  // license_type string that could contain characters unsafe for a CSS
  // selector.
  function toggleGroupSelection(groupKey, shouldSelect) {
    const serviceRows = buildServiceRows(allOrgs);
    const groups = groupServiceRows(serviceRows, allOrgs);
    const group = groups.find(g => g.key === groupKey);
    if (!group) return;
    group.rows.forEach(r => {
      if (shouldSelect) selectedServiceKeys.add(r.key);
      else selectedServiceKeys.delete(r.key);
    });
  }

  function changeCellHtml(change) {
    if (change === 0) return '<span class="text-rewst-gray dark:text-gray-500">0</span>';
    const isPositive = change > 0; // vendor > psa => under-billed (billing_gap direction)
    const icon = isPositive ? 'arrow_upward' : 'arrow_downward';
    const colorClass = isPositive ? 'text-rewst-error' : 'text-rewst-warning';
    return `<span class="inline-flex items-center gap-0.5 font-medium ${colorClass}"><span class="material-icons" style="font-size:14px;">${icon}</span>${Math.abs(change)}</span>`;
  }

  function dollarCellHtml(amount) {
    if (amount === null || amount === undefined) return '<span class="text-rewst-gray dark:text-gray-500 italic text-xs">no cost set</span>';
    if (amount === 0) return '<span class="text-rewst-gray dark:text-gray-500">&mdash;</span>';
    return `<span class="font-medium">${esc(fmtDollars(amount))}</span>`;
  }

  function groupDollarCellHtml({ total, hasUnknown }) {
    if (total === 0 && !hasUnknown) return '<span class="text-rewst-gray dark:text-gray-500">&mdash;</span>';
    if (total === 0 && hasUnknown) return '<span class="text-rewst-gray dark:text-gray-500 italic text-xs">no cost set</span>';
    return `<span class="font-medium">${esc(fmtDollars(total))}${hasUnknown ? '+' : ''}</span>`;
  }

  function groupParentRowHtml(g) {
    const isExpanded = expandedGroups.has(g.key);
    const agg = g.agg;
    const badge = OUTCOME_BADGE[agg.status] || OUTCOME_BADGE.no_data;
    const hasRows = g.rows.length > 0;
    const sourceLabel = agg.sources.size === 1 ? Array.from(agg.sources)[0] : (agg.sources.size > 1 ? 'Mixed' : '—');
    const cbState = hasRows ? checkboxStateForGroup(g) : null;
    const checkboxHtml = hasRows
      ? `<input type="checkbox" class="abr-recon-group-checkbox" data-group-key="${esc(g.key)}" ${cbState.checked ? 'checked' : ''} ${cbState.indeterminate ? 'data-indeterminate="1"' : ''} />`
      : '';

    const ghostFlag = (groupBy === 'account' && g.org && g.org.ghostUsers && g.org.ghostUsers.length > 0)
      ? ` <span class="material-icons" style="font-size:14px; vertical-align:middle; opacity:0.6; cursor:help;" title="${esc(String(g.org.ghostUsers.length))} possible ghost license(s) — see customer detail">block</span>`
      : '';

    const nameCell = groupBy === 'account'
      ? `<button class="text-left font-medium text-rewst-black dark:text-white hover:text-rewst-teal transition-colors" data-open-org="${esc(g.key)}">${esc(g.label)}</button>${ghostFlag}`
      : `<span class="font-medium text-rewst-black dark:text-white">${esc(g.label)}</span>`;

    const subtitle = groupBy === 'account'
      ? `${g.rows.length} service${g.rows.length === 1 ? '' : 's'}`
      : `${g.rows.length} customer${g.rows.length === 1 ? '' : 's'}`;

    return `
      <tr class="abr-recon-parent-row border-b border-gray-100 dark:border-gray-800 hover:bg-rewst-light dark:hover:bg-gray-800/60">
        <td class="py-3 pl-4 pr-2">${checkboxHtml}</td>
        <td class="py-3 pr-2">
          <div class="flex items-center gap-2">
            <button class="abr-recon-toggle material-icons text-rewst-gray dark:text-gray-400" data-group-key="${esc(g.key)}" style="font-size:18px; background:none; border:none; cursor:pointer; ${hasRows ? '' : 'visibility:hidden;'}">${isExpanded ? 'expand_more' : 'chevron_right'}</button>
            <div>
              <div>${nameCell}${agg.hasNewGap ? ' <span class="badge badge-error">NEW</span>' : ''}</div>
              <div class="text-xs text-rewst-gray dark:text-gray-500">${esc(subtitle)}</div>
            </div>
          </div>
        </td>
        <td class="py-3 pr-2 text-rewst-gray dark:text-gray-400">${hasRows ? esc(sourceLabel) : '—'}</td>
        <td class="py-3 pr-2 text-right">${hasRows ? agg.psaQty : '<span class="text-rewst-gray dark:text-gray-500">&mdash;</span>'}</td>
        <td class="py-3 pr-2 text-right">${hasRows ? agg.vendorQty : '<span class="text-rewst-gray dark:text-gray-500">&mdash;</span>'}</td>
        <td class="py-3 pr-2 text-right">${hasRows ? changeCellHtml(agg.change) : '<span class="text-rewst-gray dark:text-gray-500">&mdash;</span>'}</td>
        <td class="py-3 pr-2">${badgeHtml(badge.color, badge.label)}</td>
        <td class="py-3 pr-4 text-right">${hasRows ? groupDollarCellHtml({ total: agg.dollarImpact, hasUnknown: agg.hasUnknownCost }) : '<span class="text-rewst-gray dark:text-gray-500">&mdash;</span>'}</td>
      </tr>
    `;
  }

  function serviceChildRowHtml(r) {
    const badge = OUTCOME_BADGE[r.outcome] || OUTCOME_BADGE.no_data;
    const checked = selectedServiceKeys.has(r.key);
    const nameCell = groupBy === 'account'
      ? esc(r.license_type)
      : `<button class="text-left hover:text-rewst-teal transition-colors" data-open-org="${esc(r.org_id)}">${esc(r.org_name)}</button>`;

    return `
      <tr class="abr-recon-child-row border-b border-gray-100 dark:border-gray-800 bg-rewst-light/40 dark:bg-gray-900/40 hover:bg-rewst-light dark:hover:bg-gray-800/60">
        <td class="py-2 pl-4 pr-2"><input type="checkbox" class="abr-recon-child-checkbox" data-service-key="${esc(r.key)}" ${checked ? 'checked' : ''} /></td>
        <td class="py-2 pr-2 pl-8 text-rewst-dark-gray dark:text-gray-300">${nameCell}${r.isNew ? ' <span class="badge badge-error" title="New since last run">NEW</span>' : ''}</td>
        <td class="py-2 pr-2 text-rewst-gray dark:text-gray-400">${esc(r.source)}</td>
        <td class="py-2 pr-2 text-right">${r.psaQty}</td>
        <td class="py-2 pr-2 text-right">${r.vendorQty}</td>
        <td class="py-2 pr-2 text-right">${changeCellHtml(r.change)}</td>
        <td class="py-2 pr-2">${badgeHtml(badge.color, badge.label)}</td>
        <td class="py-2 pr-4 text-right">${dollarCellHtml(r.dollarImpact)}</td>
      </tr>
    `;
  }

  function renderReconciliationToolbar(serviceRowCount) {
    const bar = document.createElement('div');
    bar.className = 'flex items-center gap-3 flex-wrap px-4 py-3 border-b border-gray-200 dark:border-gray-700';

    const searchWrap = document.createElement('div');
    searchWrap.className = 'relative';
    searchWrap.style.minWidth = '220px';
    searchWrap.innerHTML = `
      <span class="material-icons absolute text-rewst-gray dark:text-gray-500" style="left:8px; top:50%; transform:translateY(-50%); font-size:18px;">search</span>
      <input id="abr-recon-search" type="text" placeholder="Search company or service…" value="${esc(reconSearchQuery)}"
        class="pl-8 pr-3 py-1.5 text-sm border border-gray-300 dark:border-gray-600 dark:bg-gray-800 dark:text-white rounded-md w-full focus:outline-none focus:ring-1 focus:ring-rewst-teal" />
    `;
    bar.appendChild(searchWrap);

    const groupByWrap = document.createElement('div');
    groupByWrap.className = 'flex items-center gap-2';
    const groupByLabel = document.createElement('span');
    groupByLabel.className = 'text-sm text-rewst-gray dark:text-gray-400 whitespace-nowrap';
    groupByLabel.textContent = 'Group by:';
    groupByWrap.appendChild(groupByLabel);
    const groupByDropdownWrap = document.createElement('div');
    groupByDropdownWrap.style.minWidth = '160px';
    const groupByDropdown = RewstDOM.createStyledDropdown(
      [{ value: 'account', label: 'Account' }, { value: 'license_type', label: 'License Type' }],
      {
        defaultValue: groupBy,
        onChange: (option, value) => {
          groupBy = value;
          expandedGroups.clear();
          renderTableBody(allOrgs);
        },
      }
    );
    groupByDropdownWrap.appendChild(groupByDropdown);
    groupByWrap.appendChild(groupByDropdownWrap);
    bar.appendChild(groupByWrap);

    const spacer = document.createElement('div');
    spacer.className = 'flex-1';
    bar.appendChild(spacer);

    const selectedCount = selectedServiceKeys.size;
    const rightWrap = document.createElement('div');
    rightWrap.className = 'flex items-center gap-3';

    if (selectedCount > 0) {
      const countLabel = document.createElement('span');
      countLabel.className = 'text-xs text-rewst-gray dark:text-gray-400';
      countLabel.textContent = `${selectedCount} selected`;
      rightWrap.appendChild(countLabel);

      const clearBtn = document.createElement('button');
      clearBtn.className = 'btn-tertiary btn-sm';
      clearBtn.textContent = 'Clear';
      clearBtn.addEventListener('click', () => {
        selectedServiceKeys.clear();
        renderTableBody(allOrgs);
      });
      rightWrap.appendChild(clearBtn);
    }

    const approveBtn = document.createElement('button');
    approveBtn.className = 'btn-primary btn-sm';
    approveBtn.textContent = `Approve (${selectedCount})`;
    approveBtn.disabled = selectedCount === 0;
    if (selectedCount === 0) approveBtn.classList.add('opacity-50', 'cursor-not-allowed');
    approveBtn.addEventListener('click', () => handleApproveSelected());
    rightWrap.appendChild(approveBtn);

    bar.appendChild(rightWrap);
    return bar;
  }

  // Nothing here actually writes to Autotask — no such workflow exists yet
  // (confirmed with Chase; see docs/autotask-sync-workflow-spec.md).
  // This panel shows exactly what approving would do once that workflow
  // exists, so the interaction is real and demonstrable without ever
  // claiming a sync happened that didn't.
  function handleApproveSelected() {
    if (selectedServiceKeys.size === 0) return;

    const serviceRows = buildServiceRows(allOrgs);
    const selectedRows = serviceRows.filter(r => selectedServiceKeys.has(r.key));

    document.getElementById('drawer-title').textContent = `Approve ${selectedRows.length} item${selectedRows.length === 1 ? '' : 's'}`;
    const body = document.getElementById('drawer-body');
    body.innerHTML = '';

    const notice = document.createElement('div');
    notice.className = 'card card-warning mb-4';
    notice.innerHTML = `
      <div class="flex items-center gap-2 mb-1">
        <span class="material-icons text-rewst-warning" style="font-size:18px;">warning_amber</span>
        <h3 class="text-sm font-semibold text-rewst-black dark:text-white">Nothing has been changed in Autotask</h3>
      </div>
      <p class="text-xs text-rewst-gray dark:text-gray-400">There isn't a Rewst workflow yet that writes an approved quantity back to Autotask. This panel shows exactly what approving these ${selectedRows.length} item${selectedRows.length === 1 ? '' : 's'} would do once that workflow exists — nothing is synced right now.</p>
    `;
    body.appendChild(notice);

    const list = document.createElement('div');
    list.className = 'space-y-2 mb-4';
    selectedRows.forEach(r => {
      const row = document.createElement('div');
      row.className = 'flex items-center justify-between text-sm border border-gray-200 dark:border-gray-700 rounded-md px-3 py-2';
      row.innerHTML = `
        <div>
          <div class="font-medium text-rewst-black dark:text-white">${esc(r.org_name)}</div>
          <div class="text-xs text-rewst-gray dark:text-gray-400">${esc(r.license_type)}</div>
        </div>
        <div class="text-right text-xs">
          <div class="text-rewst-black dark:text-white">Autotask ${r.psaQty} &rarr; ${r.vendorQty}</div>
          <div class="text-rewst-gray dark:text-gray-500">would be set to match Sherweb</div>
        </div>
      `;
      list.appendChild(row);
    });
    body.appendChild(list);

    const closeBtn = document.createElement('button');
    closeBtn.className = 'btn-secondary btn-sm';
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', () => window.closeDrawer());
    body.appendChild(closeBtn);

    window.openDrawer();
  }

  function renderReconciliationTable(host, orgs) {
    const serviceRows = buildServiceRows(orgs);
    let groups = groupServiceRows(serviceRows, orgs).map(g => ({ ...g, agg: groupAggregate(g) }));

    const q = reconSearchQuery.trim().toLowerCase();
    if (q) {
      groups = groups.filter(g =>
        g.label.toLowerCase().includes(q) ||
        g.rows.some(r => r.license_type.toLowerCase().includes(q) || r.org_name.toLowerCase().includes(q))
      );
    }

    groups.sort((a, b) => {
      const rankA = STATUS_SORT_RANK[a.agg.status] || 99;
      const rankB = STATUS_SORT_RANK[b.agg.status] || 99;
      if (rankA !== rankB) return rankA - rankB;
      if (b.agg.dollarImpact !== a.agg.dollarImpact) return b.agg.dollarImpact - a.agg.dollarImpact;
      return a.label.localeCompare(b.label);
    });

    const hiddenOrgCount = groupBy === 'license_type' ? orgs.filter(o => o.licenseRows.length === 0).length : 0;

    const wrap = document.createElement('div');
    wrap.className = 'card p-0 overflow-hidden';
    wrap.appendChild(renderReconciliationToolbar(serviceRows.length));

    if (groups.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'text-center py-10 text-sm text-rewst-gray dark:text-gray-400';
      empty.textContent = q ? `No matches for "${q}".` : 'Nothing to reconcile.';
      wrap.appendChild(empty);
      host.appendChild(wrap);
      return;
    }

    const table = document.createElement('table');
    table.className = 'w-full text-sm';
    table.innerHTML = `
      <thead>
        <tr class="border-b border-gray-200 dark:border-gray-700 text-left text-xs uppercase tracking-wide text-rewst-gray dark:text-gray-500">
          <th class="py-2 pl-4 pr-2 w-8"></th>
          <th class="py-2 pr-2">${groupBy === 'account' ? 'Company' : 'License Type'}</th>
          <th class="py-2 pr-2">Source</th>
          <th class="py-2 pr-2 text-right">PSA</th>
          <th class="py-2 pr-2 text-right">Vendor</th>
          <th class="py-2 pr-2 text-right">Change</th>
          <th class="py-2 pr-2">Status</th>
          <th class="py-2 pr-4 text-right">$ Impact</th>
        </tr>
      </thead>
      <tbody></tbody>
    `;
    const tbody = table.querySelector('tbody');
    groups.forEach(g => {
      tbody.insertAdjacentHTML('beforeend', groupParentRowHtml(g));
      if (expandedGroups.has(g.key)) {
        g.rows.forEach(r => tbody.insertAdjacentHTML('beforeend', serviceChildRowHtml(r)));
      }
    });
    wrap.appendChild(table);

    if (hiddenOrgCount > 0) {
      const note = document.createElement('p');
      note.className = 'text-xs text-rewst-gray dark:text-gray-500 px-4 py-2 border-t border-gray-200 dark:border-gray-700';
      note.textContent = `${hiddenOrgCount} customer${hiddenOrgCount === 1 ? '' : 's'} with no reconciliation data ${hiddenOrgCount === 1 ? 'is' : 'are'} hidden in this view — switch Group By to Account to see them.`;
      wrap.appendChild(note);
    }

    host.appendChild(wrap);

    // Indeterminate is a DOM property, not an HTML attribute — must be set
    // imperatively after the markup lands.
    wrap.querySelectorAll('.abr-recon-group-checkbox[data-indeterminate="1"]').forEach(cb => {
      cb.indeterminate = true;
    });
  }

  // Delegated event handling, bound ONCE on #abr-host (which is never
  // destroyed — only its innerHTML is rebuilt on every render) rather than
  // re-bound on every renderTableBody() call. Avoids stacking duplicate
  // listeners across repeated renders.
  function setupReconciliationTableDelegation() {
    const host = document.getElementById('abr-host');

    host.addEventListener('click', (e) => {
      const openBtn = e.target.closest('[data-open-org]');
      if (openBtn) {
        const org = allOrgs.find(o => o.org_id === openBtn.getAttribute('data-open-org'));
        if (org) openOrgDetail(org);
        return;
      }
      const toggleBtn = e.target.closest('.abr-recon-toggle');
      if (toggleBtn) {
        const key = toggleBtn.getAttribute('data-group-key');
        if (expandedGroups.has(key)) expandedGroups.delete(key);
        else expandedGroups.add(key);
        renderTableBody(allOrgs);
      }
    });

    host.addEventListener('change', (e) => {
      const groupCb = e.target.closest('.abr-recon-group-checkbox');
      if (groupCb) {
        toggleGroupSelection(groupCb.getAttribute('data-group-key'), groupCb.checked);
        renderTableBody(allOrgs);
        return;
      }
      const childCb = e.target.closest('.abr-recon-child-checkbox');
      if (childCb) {
        const key = childCb.getAttribute('data-service-key');
        if (childCb.checked) selectedServiceKeys.add(key);
        else selectedServiceKeys.delete(key);
        renderTableBody(allOrgs);
      }
    });

    // 'input' bubbles, so this can be delegated the same way even though
    // the search box itself gets torn down and recreated on every render
    // (see the focus-restore logic in renderTableBody for why that doesn't
    // lose the user's typing focus).
    host.addEventListener('input', (e) => {
      if (e.target.id === 'abr-recon-search') {
        reconSearchQuery = e.target.value;
        renderTableBody(allOrgs);
      }
    });
  }

  function renderActiveFilterBar(host) {
    if (statusQuickFilter === 'all' && licenseTypeFilters.length === 0) return;

    const bar = document.createElement('div');
    bar.className = 'flex items-center flex-wrap gap-2 mb-3';

    const label = document.createElement('span');
    label.className = 'text-xs text-rewst-gray dark:text-gray-400';
    label.textContent = 'Filtered by:';
    bar.appendChild(label);

    if (statusQuickFilter !== 'all') {
      const badge = OUTCOME_BADGE[statusQuickFilter] || OUTCOME_BADGE.no_data;
      const chip = document.createElement('button');
      chip.className = 'flex items-center gap-1';
      chip.innerHTML = badgeHtml(badge.color, badge.label) + '<span class="material-icons text-xs" style="font-size:14px;">close</span>';
      chip.title = 'Clear status filter';
      chip.addEventListener('click', () => {
        statusQuickFilter = 'all';
        renderMetrics(allOrgs);
        renderTableBody(allOrgs);
      });
      bar.appendChild(chip);
    }

    // One removable chip per selected license type, not a single combined
    // chip — matches the multi-select's own tag-per-value UI, and lets a
    // user drop one SKU from the filter without clearing all of them.
    licenseTypeFilters.forEach(lt => {
      const chip = document.createElement('button');
      chip.className = 'flex items-center gap-1 text-xs px-2 py-1 rounded-full bg-rewst-light dark:bg-gray-700 text-rewst-dark-gray dark:text-gray-200';
      chip.innerHTML = `${esc(lt)} <span class="material-icons text-xs" style="font-size:14px;">close</span>`;
      chip.title = `Remove "${lt}" from the license type filter`;
      chip.addEventListener('click', () => {
        licenseTypeFilters = licenseTypeFilters.filter(v => v !== lt);
        renderTableBody(allOrgs);
      });
      bar.appendChild(chip);
    });

    const clearAll = document.createElement('button');
    clearAll.className = 'text-xs text-rewst-teal hover:underline ml-1';
    clearAll.textContent = 'Clear all';
    clearAll.addEventListener('click', () => {
      statusQuickFilter = 'all';
      licenseTypeFilters = [];
      renderMetrics(allOrgs);
      renderTableBody(allOrgs);
    });
    bar.appendChild(clearAll);

    host.appendChild(bar);
  }

  function renderTableBody(orgs) {
    const host = document.getElementById('abr-host');

    // The reconciliation table's search box (and every checkbox/toggle) is
    // rebuilt from scratch on every call — including the call this exact
    // input's own 'input' event triggers on every keystroke (see
    // setupReconciliationTableDelegation). Capture focus/caret first and
    // restore it after, or typing in the search box would lose focus after
    // every single character.
    const searchHadFocus = document.activeElement && document.activeElement.id === 'abr-recon-search';
    const searchCaret = searchHadFocus ? document.activeElement.selectionStart : null;

    host.innerHTML = '';

    // Three filters combine (AND): the hero-card status quick-filter, the
    // inline License Type multi-select (both pre-filter which orgs even
    // reach the table), and the table's own inline per-column dropdowns
    // (which further narrow within whatever's already been pre-filtered).
    // Within the License Type filter itself, selected SKUs combine as OR —
    // an org matching *any* selected SKU passes.
    const filtered = orgs.filter(o => {
      if (statusQuickFilter !== 'all' && o.status !== statusQuickFilter) return false;
      if (licenseTypeFilters.length > 0 && !o.licenseRows.some(r => licenseTypeFilters.includes(r.license_type))) return false;
      return true;
    });

    if (orgs.length === 0) {
      host.innerHTML = `
        <div class="card text-center py-12">
          <span class="material-icons text-4xl text-rewst-gray dark:text-gray-500 mb-2" style="opacity:0.5;">inbox</span>
          <p class="text-rewst-gray dark:text-gray-400">The workflow returned no customer data.</p>
        </div>
      `;
      document.getElementById('abr-legend').style.display = 'none';
      document.getElementById('abr-trend-section').style.display = 'none';
      return;
    }

    document.getElementById('abr-legend').style.display = 'flex';
    document.getElementById('abr-trend-section').style.display = 'block';
    renderLicenseTypeFilterControl(host);
    renderActiveFilterBar(host);

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'card text-center py-12';
      empty.innerHTML = `
        <span class="material-icons text-4xl text-rewst-gray dark:text-gray-500 mb-2" style="opacity:0.5;">filter_alt_off</span>
        <p class="text-rewst-gray dark:text-gray-400">No customers match the current filter.</p>
        <button id="abr-clear-all-filters" class="btn-tertiary btn-sm mt-3">Clear filters</button>
      `;
      host.appendChild(empty);
      const clearBtn = document.getElementById('abr-clear-all-filters');
      if (clearBtn) {
        clearBtn.addEventListener('click', () => {
          statusQuickFilter = 'all';
          licenseTypeFilters = [];
          renderMetrics(allOrgs);
          renderTableBody(allOrgs);
        });
      }
      return;
    }

    renderReconciliationTable(host, filtered);

    if (searchHadFocus) {
      const input = document.getElementById('abr-recon-search');
      if (input) {
        input.focus();
        if (searchCaret !== null) input.setSelectionRange(searchCaret, searchCaret);
      }
    }
  }

  // ─────────────────────────────────────────────────────────
  //  DETAIL VIEW — single customer, full width, own interactive tables
  // ─────────────────────────────────────────────────────────
  function openOrgDetail(org) {
    showDetailView(org);
  }

  function renderDetailView(org) {
    const host = document.getElementById('abr-detail-view');
    host.innerHTML = '';

    const badge = OUTCOME_BADGE[org.status] || OUTCOME_BADGE.no_data;

    const headerRow = document.createElement('div');
    headerRow.className = 'flex items-start justify-between flex-wrap gap-3 mb-6';
    headerRow.innerHTML = `
      <div>
        <button id="abr-back-btn" class="btn-tertiary btn-sm flex items-center gap-1 mb-3">
          <span class="material-icons" style="font-size:16px;">arrow_back</span>
          All Customers
        </button>
        <h2 class="text-xl font-semibold text-rewst-black dark:text-white">${esc(org.org_name)}</h2>
        <div class="mt-2">${badgeHtml(badge.color, badge.label)}</div>
        ${org.exceptionReason ? `<p class="text-xs text-rewst-gray dark:text-gray-400 mt-2">Missing: ${esc((org.exceptionMissing || []).join(', ') || org.exceptionReason)}</p>` : ''}
      </div>
    `;
    host.appendChild(headerRow);
    document.getElementById('abr-back-btn').addEventListener('click', showListView);

    if (org.licenseRows.length > 0) {
      const licTitle = document.createElement('h3');
      licTitle.className = 'text-base font-semibold text-rewst-black dark:text-white mb-2';
      licTitle.textContent = 'License Reconciliation';
      host.appendChild(licTitle);

      const licRowsWithImpact = org.licenseRows.map(r => {
        const units = r.outcome === 'billing_gap' ? (r.purchased_qty - r.invoiced_qty)
          : r.outcome === 'provisioning_gap' ? (r.invoiced_qty - r.purchased_qty)
          : 0;
        const dollarImpact = units > 0 ? LicenseCostSettings.costFor(r.license_type, units) : (units === 0 ? 0 : null);
        return { ...r, outcomeLabel: (OUTCOME_BADGE[r.outcome] || OUTCOME_BADGE.no_data).label, dollarImpact };
      });

      const licColumns = ['license_type', 'purchased_qty', 'invoiced_qty', 'outcomeLabel'];
      const licHeaders = {
        license_type: 'License',
        purchased_qty: 'Purchased',
        invoiced_qty: 'Invoiced',
        outcomeLabel: 'Status',
      };
      const licTransforms = {
        outcomeLabel: (val, row) => badgeHtml(LABEL_TO_COLOR[val] || 'gray', val)
          + (row.isNew ? ' <span class="badge badge-error" title="This discrepancy wasn\'t present in the previous run — see Reconciliation Trend">NEW</span>' : ''),
      };

      // Only show the $ impact column once at least one license type has a
      // configured cost — otherwise every row would just show "—".
      if (LicenseCostSettings.hasAnyCost()) {
        licColumns.push('dollarImpact');
        licHeaders.dollarImpact = 'Est. $ Impact';
        licTransforms.dollarImpact = (val) => (val === null || val === undefined)
          ? '<span class="text-rewst-gray dark:text-gray-500 italic">no cost set</span>'
          : (val === 0 ? '<span class="text-rewst-gray dark:text-gray-500">—</span>' : `<span class="font-medium">${esc(fmtDollars(val))}/mo</span>`);
      }

      const licTable = RewstDOM.createTable(licRowsWithImpact, {
        columns: licColumns,
        headers: licHeaders,
        transforms: licTransforms,
        filters: {
          outcomeLabel: { label: 'Status', type: 'dropdown' },
        },
        searchable: true,
        sortable: true,
        pagination: 10,
        paginationOptions: [10, 25, 50],
      });
      host.appendChild(licTable);
    }

    if (org.ghostUsers.length > 0) {
      const ghostWrap = document.createElement('div');
      ghostWrap.className = 'card card-warning mt-8';
      ghostWrap.innerHTML = `
        <div class="flex items-center gap-2 mb-1">
          <span class="material-icons text-rewst-warning" style="font-size:18px;">block</span>
          <h3 class="text-base font-semibold text-rewst-black dark:text-white">Possible License Waste (${org.ghostUsers.length})</h3>
        </div>
        <p class="text-xs text-rewst-gray dark:text-gray-400 mb-3">Licensed users whose IT Glue contact type is "Not in IT Glue" or "Non Billable" — likely departed or non-billable accounts still holding a paid seat.</p>
      `;
      host.appendChild(ghostWrap);

      const ghostRows = org.ghostUsers.map(u => ({
        displayName: u.displayName || '',
        userPrincipalName: u.userPrincipalName || '',
        contact_type: u.contact_type || '',
        licenses: summarizeUserLicenses(u),
      }));

      const ghostTable = RewstDOM.createTable(ghostRows, {
        columns: ['displayName', 'userPrincipalName', 'contact_type', 'licenses'],
        headers: {
          displayName: 'Name',
          userPrincipalName: 'UPN',
          contact_type: 'Contact Type',
          licenses: 'Licenses',
        },
        searchable: false,
        sortable: true,
        pagination: 10,
      });
      host.appendChild(ghostTable);
    }

    if (org.m365Users.length > 0) {
      const m365Title = document.createElement('h3');
      m365Title.className = 'text-base font-semibold text-rewst-black dark:text-white mt-8 mb-2';
      m365Title.textContent = `M365 Users (${org.m365Users.length})`;
      host.appendChild(m365Title);

      const userRows = org.m365Users.map(u => ({
        displayName: u.displayName || '',
        userPrincipalName: u.userPrincipalName || '',
        contact_type: u.contact_type || '',
        licenses: summarizeUserLicenses(u),
      }));

      const userTable = RewstDOM.createTable(userRows, {
        columns: ['displayName', 'userPrincipalName', 'contact_type', 'licenses'],
        headers: {
          displayName: 'Name',
          userPrincipalName: 'UPN',
          contact_type: 'Contact Type',
          licenses: 'Licenses',
        },
        filters: {
          contact_type: { label: 'Contact Type', type: 'dropdown' },
        },
        searchable: true,
        sortable: true,
        pagination: 25,
        paginationOptions: [25, 50, 100],
      });
      host.appendChild(userTable);
    }

    if (org.licenseRows.length === 0 && org.m365Users.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'text-sm text-rewst-gray dark:text-gray-400';
      empty.textContent = 'No license reconciliation or M365 data available for this customer in the last run.';
      host.appendChild(empty);
    }
  }

  function renderErrorState(message, title) {
    const host = document.getElementById('abr-host');
    document.getElementById('abr-picker-wrap').style.display = 'none';
    document.getElementById('abr-dollar-header').style.display = 'none';
    document.getElementById('abr-metrics-primary').style.display = 'none';
    document.getElementById('abr-metrics-secondary').style.display = 'none';
    document.getElementById('abr-metrics-hint').style.display = 'none';
    document.getElementById('abr-legend').style.display = 'none';
    document.getElementById('abr-trend-section').style.display = 'none';
    host.innerHTML = `
      <div class="card text-center py-12">
        <span class="material-icons text-4xl text-rewst-error mb-2">error_outline</span>
        <p class="text-rewst-error font-medium">${esc(title || 'Failed to load reconciliation data')}</p>
        <p class="text-sm text-rewst-gray dark:text-gray-400 mt-2 max-w-lg mx-auto">${esc(message)}</p>
      </div>
    `;
  }

  // Pull whatever internal error detail Rewst recorded for this execution —
  // same convention as the sibling billing-reconciliation.js app.
  function getExecutionErrors(result) {
    return result?.errors || result?.execution?.conductor?.errors || [];
  }

  // ─────────────────────────────────────────────────────────
  //  TREND OVER TIME
  //
  // rewst.getRecentExecutions() (the documented RewstApp method) does NOT
  // include conductor.output in its query — it's built for scanning
  // execution metadata across a fleet of orgs, not for reading a single
  // workflow's historical results. rewst.getExecutionStatus(id, true) does
  // include output, but also always fetches full taskLogs (unneeded here)
  // and is one call per execution. Since we already know the exact
  // workflow ID and only care about our own org's history, a single
  // hand-written query (same shape as the shared lib's own
  // getWorkflowExecutions query, trimmed to what we need plus
  // conductor.output added) gets the last N runs in one round trip.
  // ─────────────────────────────────────────────────────────
  async function fetchExecutionHistory(limit = 12) {
    const query = `
      query getBillingReconHistory($where: WorkflowExecutionWhereInput!, $order: [[String!]!], $search: WorkflowExecutionSearchInput, $limit: Int) {
        workflowExecutions(where: $where, order: $order, search: $search, limit: $limit) {
          id
          status
          createdAt
          conductor { output }
        }
      }
    `;
    const variables = {
      where: { workflowId: WORKFLOW_ID },
      order: [['createdAt', 'desc']],
      search: { orgId: { _eq: rewst.orgId } },
      limit,
    };
    const result = await rewst._graphql('getBillingReconHistory', query, variables);
    return result?.workflowExecutions || [];
  }

  // Collapses one execution's raw output into the handful of numbers the
  // trend table needs, using the exact same field names/parsing as the
  // main loadData() path (safeParseArray, same outcome vocabulary) so the
  // "current run" row in the trend table always matches the live dashboard
  // above it.
  function summarizeRunOutput(output) {
    const comparisonResults = safeParseArray(output.comparison_results);
    const allOrgResults = safeParseArray(output.all_org_results);

    const orgGapState = {};
    comparisonResults.forEach(r => {
      if (!r || !r.org_id) return;
      if (!orgGapState[r.org_id]) orgGapState[r.org_id] = { billingGap: false, provisioningGap: false, any: false };
      orgGapState[r.org_id].any = true;
      if (r.outcome === 'billing_gap') orgGapState[r.org_id].billingGap = true;
      if (r.outcome === 'provisioning_gap') orgGapState[r.org_id].provisioningGap = true;
    });

    let inSync = 0, billingGap = 0, provisioningGap = 0;
    Object.values(orgGapState).forEach(s => {
      if (s.billingGap) billingGap++;
      else if (s.provisioningGap) provisioningGap++;
      else if (s.any) inSync++;
    });

    const exceptions = allOrgResults.filter(r => r && r.outcome === 'exception').length;
    const totalCustomers = new Set([
      ...comparisonResults.map(r => r?.org_id).filter(Boolean),
      ...allOrgResults.map(r => r?.org_id).filter(Boolean),
    ]).size;

    let underBilledUnits = 0, overProvisionedUnits = 0;
    comparisonResults.forEach(r => {
      if (!r) return;
      if (r.outcome === 'billing_gap') underBilledUnits += (num(r.purchased_qty) - num(r.invoiced_qty));
      else if (r.outcome === 'provisioning_gap') overProvisionedUnits += (num(r.invoiced_qty) - num(r.purchased_qty));
    });

    // "org_id|license_type" keys currently in a gap state — used to detect
    // newly-appeared gaps by diffing this run's set against the previous
    // run's set.
    const gapKeys = new Set(
      comparisonResults
        .filter(r => r && (r.outcome === 'billing_gap' || r.outcome === 'provisioning_gap'))
        .map(r => `${r.org_id}|${r.license_type}`)
    );

    return { totalCustomers, inSync, billingGap, provisioningGap, exceptions, underBilledUnits, overProvisionedUnits, gapKeys };
  }

  function renderTrendTable(runs) {
    const host = document.getElementById('abr-trend-host');
    host.innerHTML = '';

    if (runs.length === 0) {
      host.innerHTML = '<p class="text-sm text-rewst-gray dark:text-gray-400">No historical runs with usable output were found.</p>';
      return;
    }

    const rows = runs.map(r => ({
      createdAt: r.createdAt, // raw ISO string — sorts correctly lexicographically; display via transform
      totalCustomers: r.totalCustomers,
      inSync: r.inSync,
      billingGap: r.billingGap,
      provisioningGap: r.provisioningGap,
      exceptions: r.exceptions,
      underBilledUnits: r.underBilledUnits,
      overProvisionedUnits: r.overProvisionedUnits,
    }));

    const table = RewstDOM.createTable(rows, {
      title: 'Reconciliation History',
      columns: ['createdAt', 'totalCustomers', 'inSync', 'billingGap', 'provisioningGap', 'exceptions', 'underBilledUnits', 'overProvisionedUnits'],
      headers: {
        createdAt: 'Run Date',
        totalCustomers: 'Customers',
        inSync: 'In Sync',
        billingGap: 'Billing Gap',
        provisioningGap: 'Provisioning Gap',
        exceptions: 'Exceptions',
        underBilledUnits: 'Under-Billed Units',
        overProvisionedUnits: 'Over-Provisioned Units',
      },
      transforms: {
        createdAt: (val) => esc(fmtDateTime(val) || val),
      },
      defaultSort: { column: 'createdAt', direction: 'desc' },
      searchable: false,
      sortable: true,
      pagination: 12,
      paginationOptions: [12, 25, 50],
    });
    host.appendChild(table);
  }

  async function loadTrend() {
    if (trendLoading) return;
    trendLoading = true;

    const toggleBtn = document.getElementById('abr-trend-toggle');
    const host = document.getElementById('abr-trend-host');
    host.style.display = 'block';
    RewstDOM.showTableSkeleton('#abr-trend-host', 5);

    try {
      const executions = await fetchExecutionHistory(12);

      const parsed = executions.map(exec => {
        let output = {};
        try {
          const raw = exec.conductor?.output;
          output = typeof raw === 'string' ? JSON.parse(raw) : (raw || {});
        } catch (e) {
          console.warn('[AutotaskBillingRecon] failed to parse historical execution output', exec.id, e);
        }
        return { id: exec.id, status: exec.status, createdAt: exec.createdAt, ...summarizeRunOutput(output) };
      })
        .filter(r => r.totalCustomers > 0)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

      trendRuns = parsed;

      // Flag newly-appeared gaps: compare the most recent history entry's
      // gap keys against the one before it. Annotates the already-loaded
      // allOrgs so both the customer table and detail pages can show a
      // "NEW" indicator without a second fetch.
      if (parsed.length >= 2) {
        const previousGapKeys = parsed[1].gapKeys;
        const currentGapKeys = parsed[0].gapKeys;
        const newlyAppeared = new Set([...currentGapKeys].filter(k => !previousGapKeys.has(k)));

        allOrgs.forEach(org => {
          org.licenseRows.forEach(r => {
            r.isNew = newlyAppeared.has(`${org.org_id}|${r.license_type}`);
          });
          org.hasNewGap = org.licenseRows.some(r => r.isNew);
        });

        renderTableBody(allOrgs);
        if (document.getElementById('abr-detail-view').style.display !== 'none' && selectedOrgId) {
          const openOrg = allOrgs.find(o => o.org_id === selectedOrgId);
          if (openOrg) renderDetailView(openOrg);
        }
      }

      renderTrendTable(parsed);
      if (toggleBtn) {
        toggleBtn.innerHTML = '<span class="material-icons" style="font-size:16px;">show_chart</span> Hide Reconciliation Trend';
      }
    } catch (err) {
      console.error('[AutotaskBillingRecon] loadTrend failed:', err);
      host.innerHTML = `<p class="text-sm text-rewst-error">Failed to load trend history: ${esc(err.message || 'unknown error')}</p>`;
    } finally {
      trendLoading = false;
    }
  }

  attachInfoTooltip(
    document.getElementById('abr-trend-info-icon'),
    "Loads the last 12 executions of this workflow directly from Rewst (one extra API call, only on demand) and rolls each run's comparison_results/all_org_results up into per-run totals. Also compares the two most recent runs to flag any discrepancy that's new since last time (NEW badges in the table and detail pages)."
  );

  document.getElementById('abr-trend-toggle').addEventListener('click', async () => {
    const host = document.getElementById('abr-trend-host');
    const toggleBtn = document.getElementById('abr-trend-toggle');
    const isHidden = host.style.display === 'none';

    if (!isHidden) {
      host.style.display = 'none';
      toggleBtn.innerHTML = '<span class="material-icons" style="font-size:16px;">show_chart</span> Show Reconciliation Trend';
      return;
    }

    if (trendRuns === null) {
      await loadTrend();
    } else {
      host.style.display = 'block';
      toggleBtn.innerHTML = '<span class="material-icons" style="font-size:16px;">show_chart</span> Hide Reconciliation Trend';
    }
  });

  // ─────────────────────────────────────────────────────────
  //  DATA
  // ─────────────────────────────────────────────────────────
  async function loadData() {
    // Always land back on the list view for a (re)load — the underlying
    // data may have changed, and a stale detail view for a customer that
    // no longer exists (or whose data changed shape) would be confusing.
    showListView();
    document.getElementById('abr-metrics-primary').style.display = 'none';
    document.getElementById('abr-metrics-secondary').style.display = 'none';
    document.getElementById('abr-metrics-hint').style.display = 'none';
    document.getElementById('abr-legend').style.display = 'none';
    document.getElementById('abr-trend-section').style.display = 'none';

    // A fresh load means the underlying executions may have changed —
    // don't carry over stale trend history or "new gap" annotations from
    // the previous load.
    trendRuns = null;
    const trendHost = document.getElementById('abr-trend-host');
    trendHost.style.display = 'none';
    trendHost.innerHTML = '';
    const trendToggleBtn = document.getElementById('abr-trend-toggle');
    if (trendToggleBtn) {
      trendToggleBtn.innerHTML = '<span class="material-icons" style="font-size:16px;">show_chart</span> Show Reconciliation Trend';
    }

    RewstDOM.showTableSkeleton('#abr-host', 8);

    try {
      const result = await rewst.getLastWorkflowExecution(WORKFLOW_ID);
      console.log('[AutotaskBillingRecon] raw execution result:', result);

      const out = result?.output || {};
      const comparisonResults = safeParseArray(out.comparison_results);
      const allOrgResults = safeParseArray(out.all_org_results);
      const dataFetchedOrgs = safeParseArray(out.data_fetched_orgs);
      const m365CsvMap = safeParseObject(out.m365_csv_map);

      const hasAnySource = comparisonResults.length || allOrgResults.length || dataFetchedOrgs.length || Object.keys(m365CsvMap).length;

      if (!hasAnySource) {
        const execErrors = getExecutionErrors(result);
        const execStatus = result?.execution?.status;

        if (execErrors.length > 0) {
          const details = execErrors.map(e => e.message || String(e)).join(' ');
          const execErr = new Error(
            `The most recent execution is marked "${execStatus || 'unknown'}" in Rewst, but recorded an internal error and no usable output fields: ${details} Check that execution's task log in Rewst.`
          );
          execErr.isExecutionDataError = true;
          throw execErr;
        }

        throw new Error(
          'Workflow ran but returned none of the expected Output fields (comparison_results, all_org_results, data_fetched_orgs, m365_csv_map). ' +
          'This workflow\'s Output list is empty by default — add those fields in the Rewst workflow builder\'s Output tab (see the comment block at the top of this page module for the exact Jinja to paste), then re-run.'
        );
      }

      // ── Build one entry per org, keyed by org_id ──
      const orgIndex = {};
      const ensureOrg = (org_id, org_name) => {
        if (!orgIndex[org_id]) {
          orgIndex[org_id] = {
            org_id,
            org_name: org_name || org_id,
            fetchOutcome: null,
            exceptionReason: null,
            exceptionMissing: [],
            licenseRows: [],
            m365Users: [],
            hasM365: false,
            ghostUsers: [],
          };
        }
        return orgIndex[org_id];
      };

      allOrgResults.forEach(r => {
        if (!r || !r.org_id) return;
        const org = ensureOrg(r.org_id, r.org_name);
        org.fetchOutcome = r.outcome;
        if (r.outcome === 'exception') {
          org.exceptionReason = r.reason;
          org.exceptionMissing = r.missing || [];
        }
      });

      dataFetchedOrgs.forEach(o => {
        if (!o || !o.org_id) return;
        ensureOrg(o.org_id, o.org_name);
      });

      comparisonResults.forEach(r => {
        if (!r || !r.org_id) return;
        const org = ensureOrg(r.org_id, r.org_name);
        org.licenseRows.push({
          license_type: r.license_type,
          purchased_qty: num(r.purchased_qty),
          invoiced_qty: num(r.invoiced_qty),
          outcome: r.outcome,
        });
      });

      // M365 CSVs are keyed by org_name, not org_id — match by name against
      // whatever orgs we already know about. If a name in m365_csv_map
      // doesn't match any known org (shouldn't happen, but not enforced by
      // the workflow), create a name-only entry so the data isn't silently
      // dropped.
      const orgsByName = {};
      Object.values(orgIndex).forEach(o => { orgsByName[o.org_name] = o; });

      Object.entries(m365CsvMap).forEach(([orgName, csvText]) => {
        let org = orgsByName[orgName];
        if (!org) {
          org = ensureOrg(`name:${orgName}`, orgName);
          orgsByName[orgName] = org;
        }
        org.m365Users = parseCsv(csvText);
        org.hasM365 = true;
        org.ghostUsers = computeGhostUsers(org.m365Users);
      });

      allOrgs = Object.values(orgIndex).map(org => {
        org.status = computeOrgStatus(org);
        return org;
      });

      lastRunAt = result?.execution?.createdAt || result?.execution?.updatedAt || null;
      const lastRunEl = document.getElementById('abr-lastrun');
      if (lastRunEl) {
        lastRunEl.textContent = fmtDateTime(lastRunAt) ? `Last workflow run: ${fmtDateTime(lastRunAt)}` : '';
      }

      renderPicker(allOrgs);
      renderMetrics(allOrgs);
      renderTableBody(allOrgs);

    } catch (err) {
      console.error('[AutotaskBillingRecon] loadData failed:', err);
      renderErrorState(
        err.message || 'Unknown error',
        err.isExecutionDataError ? 'Latest execution has no output data' : undefined
      );
    }
  }

  // ─────────────────────────────────────────────────────────
  //  BOOT
  // ─────────────────────────────────────────────────────────
  try {
    await LicenseCostSettings.load();
  } catch (e) {
    console.warn('[AutotaskBillingRecon] failed to load license cost settings, continuing without $ estimates', e);
  }
  await loadData();
});
