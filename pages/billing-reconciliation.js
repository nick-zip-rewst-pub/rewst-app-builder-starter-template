// ============================================================
// BILLING RECONCILIATION
//
// Visualizes the output of the "Billing Reconciliation Vnet" workflow —
// an MSP-wide automation that cross-references ConnectWise Manage (PSA)
// contract/agreement quantities against live actual seat/device counts
// pulled from managed integrations (NinjaRMM, Datto RMM, ConnectWise
// Automate, Huntress, SentinelOne, Duo, Pax8, IT Glue/MyGlue, Auvik,
// Proofpoint, Microsoft 365) to surface over/under-billed clients.
//
// Data flow:
//   loadData() → rewst.getLastWorkflowExecution(WORKFLOW_ID), reads
//                result.output.final_output (array of row records),
//                falls back to parsing result.output.output_csv if
//                final_output isn't a usable array.
//
// Confirmed live output shape (verified against a real execution — see
// project notes for the full sample payload):
//   final_output: [{
//     Company, Territory,
//     'Actual Cwa', 'Actual Duo', 'Actual Sentinel', 'Actual Sentinelsku',
//     'Actual Myglue', 'Actual Pax8', 'Actual Proofpoint',
//     'Contract - CWA', 'Contract - DuoMFAEssentials', 'Contract - Sentinel',
//     'Contract - Proofpoint-Barracuda', 'Contract - Auvik',
//     'Contract - Threatlocker', 'Contract - Huntress',
//     'Contract - Huntress MDR', 'Contract - Quickpass',
//   }]
//
// Only 4 Actual/Contract pairs share a matched vendor and get a
// discrepancy badge. The remaining columns have no counterpart on the
// other side and render as plain info text with no highlight:
//   - Contract-only (no Actual counterpart): Auvik, Threatlocker,
//     Huntress, Huntress MDR, Quickpass
//   - Actual-only (no Contract counterpart): MyGlue, Pax8, Sentinel SKU
//
// Discrepancy rules for the 4 matched pairs (agreed during scoping):
//   - Contract quantity is 0                → flagged red ("No Contract")
//     (zero-contract rows are flagged rather than treated as N/A, since
//     a missing contract line is itself the thing worth surfacing)
//   - Actual > Contract                     → red ("Over") — customer is
//     using more than they're billed for
//   - Actual < Contract                     → yellow ("Under") — customer
//     is billed for more than they're using
//   - Actual === Contract (and Contract > 0)→ green ("In Sync")
//
// Company rows are rendered exactly as the workflow returns them — no
// client-side de-duplication. The live data has some companies appearing
// multiple times with varying/blank Territory values (a join fan-out
// against a company/territory reference table); that data-quality cleanup
// is being handled separately, not in this page.
// ============================================================

registerPage('billing-reconciliation', async function(container) {

  // ─────────────────────────────────────────────────────────
  //  WORKFLOW ID
  // ─────────────────────────────────────────────────────────
  const WORKFLOW_ID = '00000000-0000-0000-0000-000000000016';

  // ─────────────────────────────────────────────────────────
  //  COLUMN MAPPING
  // ─────────────────────────────────────────────────────────
  const MATCHED_PAIRS = [
    { key: 'cwa',        label: 'ConnectWise Automate', actualField: 'Actual Cwa',       contractField: 'Contract - CWA' },
    { key: 'duo',        label: 'Duo MFA',               actualField: 'Actual Duo',       contractField: 'Contract - DuoMFAEssentials' },
    { key: 'sentinel',   label: 'SentinelOne',           actualField: 'Actual Sentinel',  contractField: 'Contract - Sentinel' },
    { key: 'proofpoint', label: 'Proofpoint',            actualField: 'Actual Proofpoint',contractField: 'Contract - Proofpoint-Barracuda' },
  ];

  const INFO_ONLY_CONTRACT_FIELDS = [
    { field: 'Contract - Auvik',       label: 'Auvik' },
    { field: 'Contract - Threatlocker',label: 'ThreatLocker' },
    { field: 'Contract - Huntress',    label: 'Huntress' },
    { field: 'Contract - Huntress MDR',label: 'Huntress MDR' },
    { field: 'Contract - Quickpass',   label: 'QuickPass' },
  ];

  const INFO_ONLY_ACTUAL_FIELDS = [
    { field: 'Actual Myglue',      label: 'MyGlue' },
    { field: 'Actual Pax8',        label: 'Pax8' },
    { field: 'Actual Sentinelsku', label: 'Sentinel SKU' },
  ];

  const STATUS_BADGE = {
    flag:  { color: 'error',   label: 'No Contract' },
    over:  { color: 'error',   label: 'Over' },
    under: { color: 'warning', label: 'Under' },
    ok:    { color: 'success', label: 'In Sync' },
  };

  // ─────────────────────────────────────────────────────────
  //  STATE
  // ─────────────────────────────────────────────────────────
  let allRows = [];
  let lastRunAt = null;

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

  function fmtDateTime(iso) {
    if (!iso) return null;
    const d = new Date(iso);
    if (isNaN(d.getTime())) return null;
    return d.toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  // Minimal RFC4180-ish CSV parser — only used as a fallback if
  // final_output isn't a usable array but output_csv is present.
  function parseCsv(text) {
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

  function computeStatus(actual, contract) {
    if (contract === 0) return 'flag';
    if (actual > contract) return 'over';
    if (actual < contract) return 'under';
    return 'ok';
  }

  // Normalize a raw final_output record into a flat table row. Every
  // matched pair keeps its actual count (numeric, for sensible sort),
  // its contract count, and its computed status for the badge transform.
  function buildTableRow(raw) {
    const row = {
      company: raw['Company'] ?? raw['company'] ?? '(unknown)',
      territory: raw['Territory'] ?? raw['territory'] ?? '',
    };

    let flagCount = 0;
    MATCHED_PAIRS.forEach(p => {
      const actual = num(raw[p.actualField]);
      const contract = num(raw[p.contractField]);
      const status = computeStatus(actual, contract);
      row[p.key] = actual;
      row[p.key + '_contract'] = contract;
      row[p.key + '_status'] = status;
      if (status !== 'ok') flagCount++;
    });
    row.flagged = flagCount;

    row.otherContract = INFO_ONLY_CONTRACT_FIELDS
      .map(f => ({ label: f.label, value: num(raw[f.field]) }))
      .filter(f => f.value > 0);
    row.otherActual = INFO_ONLY_ACTUAL_FIELDS
      .map(f => ({ label: f.label, value: num(raw[f.field]) }))
      .filter(f => f.value > 0);

    return row;
  }

  function infoListHtml(arr) {
    if (!arr || arr.length === 0) {
      return '<span class="text-rewst-gray dark:text-gray-500 italic text-xs">&mdash;</span>';
    }
    return `<span class="text-xs text-rewst-dark-gray dark:text-gray-300">${arr.map(f => `${esc(f.label)}: ${f.value}`).join(', ')}</span>`;
  }

  function makePairTransform(pair) {
    return (val, row) => {
      const contract = row[pair.key + '_contract'];
      const status = row[pair.key + '_status'];
      const badge = STATUS_BADGE[status];
      return `<span class="badge badge-${badge.color}" title="${esc(pair.label)} — ${esc(badge.label)}">${val} / ${contract}</span>`;
    };
  }

  // ─────────────────────────────────────────────────────────
  //  SHELL
  // ─────────────────────────────────────────────────────────
  container.innerHTML = `
    <div class="px-8 py-6 max-w-7xl mx-auto">
      <div class="mb-6 flex items-start justify-between flex-wrap gap-3">
        <div>
          <h1 class="text-2xl font-semibold text-rewst-black dark:text-white">Billing Reconciliation</h1>
          <p class="text-sm text-rewst-gray dark:text-gray-400 mt-1">
            Contract quantities vs. live actual counts, across all managed companies.
          </p>
          <p id="billing-recon-lastrun" class="text-xs text-rewst-gray dark:text-gray-500 mt-1"></p>
        </div>
        <button id="billing-recon-refresh" class="btn-secondary btn-sm flex items-center gap-2">
          <span class="material-icons" style="font-size:16px;">refresh</span>
          Refresh
        </button>
      </div>

      <div id="billing-recon-metrics" class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-6" style="display:none;"></div>

      <div id="billing-recon-legend" class="flex items-center flex-wrap gap-4 mb-4" style="display:none;">
        <div class="flex items-center gap-2"><span class="badge badge-error">Over</span><span class="text-xs text-rewst-gray dark:text-gray-400">Actual &gt; Contract</span></div>
        <div class="flex items-center gap-2"><span class="badge badge-warning">Under</span><span class="text-xs text-rewst-gray dark:text-gray-400">Actual &lt; Contract</span></div>
        <div class="flex items-center gap-2"><span class="badge badge-error">No Contract</span><span class="text-xs text-rewst-gray dark:text-gray-400">Contract quantity is 0</span></div>
        <div class="flex items-center gap-2"><span class="badge badge-success">In Sync</span><span class="text-xs text-rewst-gray dark:text-gray-400">Actual = Contract</span></div>
      </div>

      <div id="billing-recon-host"></div>
    </div>
  `;

  document.getElementById('billing-recon-refresh').addEventListener('click', () => loadData());

  // ─────────────────────────────────────────────────────────
  //  METRICS
  // ─────────────────────────────────────────────────────────
  function renderMetrics(rows) {
    const host = document.getElementById('billing-recon-metrics');
    host.innerHTML = '';
    host.style.display = 'grid';

    const total = rows.length;
    const needsAttention = rows.filter(r => r.flagged > 0).length;
    const fullyReconciled = rows.filter(r => r.flagged === 0).length;
    const missingContract = rows.filter(r => MATCHED_PAIRS.every(p => r[p.key + '_status'] === 'flag')).length;

    host.appendChild(RewstDOM.createMetricCard({
      title: 'Total Records',
      value: String(total),
      subtitle: 'company rows from the workflow',
      icon: 'receipt_long',
      color: 'teal',
      cardClass: 'card-accent-teal',
      solidBackground: false,
    }));

    host.appendChild(RewstDOM.createMetricCard({
      title: 'Needs Attention',
      value: String(needsAttention),
      subtitle: 'rows with at least one discrepancy',
      icon: 'warning_amber',
      color: 'error',
      cardClass: 'card-accent-error',
      solidBackground: false,
    }));

    host.appendChild(RewstDOM.createMetricCard({
      title: 'Fully Reconciled',
      value: String(fullyReconciled),
      subtitle: 'actual matches contract on all 4',
      icon: 'check_circle',
      color: 'success',
      cardClass: 'card-accent-success',
      solidBackground: false,
    }));

    host.appendChild(RewstDOM.createMetricCard({
      title: 'Missing Contract Data',
      value: String(missingContract),
      subtitle: 'all 4 contract quantities are 0',
      icon: 'description',
      color: 'warning',
      cardClass: 'card-accent-warning',
      solidBackground: false,
    }));
  }

  // ─────────────────────────────────────────────────────────
  //  TABLE
  // ─────────────────────────────────────────────────────────
  function buildTable(rows) {
    const columns = ['company', 'territory', ...MATCHED_PAIRS.map(p => p.key), 'flagged', 'otherContract', 'otherActual'];

    const headers = {
      company: 'Company',
      territory: 'Territory',
      flagged: 'Flags',
      otherContract: 'Other Contracted',
      otherActual: 'Other Actual',
    };
    MATCHED_PAIRS.forEach(p => { headers[p.key] = p.label; });

    const transforms = {
      company: (val) => `<span class="font-medium text-rewst-black dark:text-white">${esc(val)}</span>`,
      territory: (val) => val ? esc(val) : '<span class="text-rewst-gray dark:text-gray-500 italic">&mdash;</span>',
      flagged: (val) => val > 0
        ? `<span class="badge badge-error">${val} flagged</span>`
        : `<span class="badge badge-success">All clear</span>`,
      otherContract: (val) => infoListHtml(val),
      otherActual: (val) => infoListHtml(val),
    };
    MATCHED_PAIRS.forEach(p => { transforms[p.key] = makePairTransform(p); });

    return RewstDOM.createTable(rows, {
      title: 'Billing Reconciliation by Company',
      columns,
      headers,
      transforms,
      filters: {
        territory: { label: 'Territory', type: 'dropdown' },
      },
      defaultSort: { column: 'flagged', direction: 'desc' },
      searchable: true,
      sortable: true,
      pagination: 25,
      paginationOptions: [25, 50, 100, 250],
    });
  }

  function renderTableBody(rows) {
    const host = document.getElementById('billing-recon-host');
    host.innerHTML = '';

    if (rows.length === 0) {
      host.innerHTML = `
        <div class="card text-center py-12">
          <span class="material-icons text-4xl text-rewst-gray dark:text-gray-500 mb-2" style="opacity:0.5;">inbox</span>
          <p class="text-rewst-gray dark:text-gray-400">The workflow returned no rows.</p>
        </div>
      `;
      document.getElementById('billing-recon-legend').style.display = 'none';
      return;
    }

    document.getElementById('billing-recon-legend').style.display = 'flex';
    host.appendChild(buildTable(rows));
  }

  function renderErrorState(message, title) {
    const host = document.getElementById('billing-recon-host');
    document.getElementById('billing-recon-metrics').style.display = 'none';
    document.getElementById('billing-recon-legend').style.display = 'none';
    host.innerHTML = `
      <div class="card text-center py-12">
        <span class="material-icons text-4xl text-rewst-error mb-2">error_outline</span>
        <p class="text-rewst-error font-medium">${esc(title || 'Failed to load reconciliation data')}</p>
        <p class="text-sm text-rewst-gray dark:text-gray-400 mt-2 max-w-lg mx-auto">${esc(message)}</p>
      </div>
    `;
  }

  // Pull whatever internal error detail Rewst recorded for this execution.
  // getLastWorkflowExecution surfaces this in two equivalent places —
  // result.errors (top-level, set from conductor.errors by the lib) and
  // result.execution.conductor.errors (raw GraphQL shape) — check both
  // since which one is populated can depend on the lib version.
  function getExecutionErrors(result) {
    return result?.errors || result?.execution?.conductor?.errors || [];
  }

  // ─────────────────────────────────────────────────────────
  //  DATA
  // ─────────────────────────────────────────────────────────
  async function loadData() {
    document.getElementById('billing-recon-metrics').style.display = 'none';
    document.getElementById('billing-recon-legend').style.display = 'none';
    RewstDOM.showTableSkeleton('#billing-recon-host', 8);

    try {
      const result = await rewst.getLastWorkflowExecution(WORKFLOW_ID);
      console.log('[BillingReconciliation] raw execution result:', result);

      const out = result?.output || {};
      let records = out.final_output;

      if (!Array.isArray(records) || records.length === 0) {
        if (typeof out.output_csv === 'string' && out.output_csv.trim()) {
          records = parseCsv(out.output_csv);
        }
      }

      if (!Array.isArray(records)) {
        const execErrors = getExecutionErrors(result);
        const execStatus = result?.execution?.status;

        if (execErrors.length > 0) {
          // This is the confusing-but-real case: the execution's overall
          // status can read "succeeded" while the conductor still recorded
          // internal task errors and never set final_output/output_csv —
          // usually because a task the final output step depends on failed
          // partway through. Surface the actual error instead of a generic
          // "no data" message so it's clear this is a workflow-side issue,
          // not an app bug.
          const details = execErrors.map(e => e.message || String(e)).join(' ');
          const execErr = new Error(
            `The most recent execution is marked "${execStatus || 'unknown'}" in Rewst, but it recorded an internal error and never wrote final_output/output_csv: ${details} Check that execution's task log in Rewst — a task upstream of the final output step likely failed.`
          );
          execErr.isExecutionDataError = true;
          throw execErr;
        }

        throw new Error('Workflow ran but returned no recognizable data (checked final_output and output_csv) — check the console for the raw output shape.');
      }

      lastRunAt = result?.execution?.createdAt || result?.execution?.updatedAt || null;
      const lastRunEl = document.getElementById('billing-recon-lastrun');
      if (lastRunEl) {
        lastRunEl.textContent = fmtDateTime(lastRunAt) ? `Last workflow run: ${fmtDateTime(lastRunAt)}` : '';
      }

      allRows = records.map(buildTableRow);
      renderMetrics(allRows);
      renderTableBody(allRows);

    } catch (err) {
      console.error('[BillingReconciliation] loadData failed:', err);
      renderErrorState(
        err.message || 'Unknown error',
        err.isExecutionDataError ? 'Latest execution has no output data' : undefined
      );
    }
  }

  // ─────────────────────────────────────────────────────────
  //  BOOT
  // ─────────────────────────────────────────────────────────
  await loadData();
});
