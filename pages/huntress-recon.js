// ============================================================
// HUNTRESS BILLING RECONCILIATION PAGE
//
// Fetches Huntress seat counts + PSA billed quantities for all
// managed orgs, surfaces only orgs with >5% discrepancy, and
// lets the technician sync each row to the PSA or dismiss it.
//
// Data flow:
//   loadData()  → runs RECON_WORKFLOW_ID, gets discrepancy array
//   syncRow()   → runs SYNC_WORKFLOW_ID with row inputs
//   ignoreRow() → removes row client-side (session-only)
//   syncAll()   → sequences syncRow() across all visible rows
//
// Workflow IDs:
//   Set RECON_WORKFLOW_ID and SYNC_WORKFLOW_ID below, or store
//   them in org variables `huntress_recon_workflow_id` and
//   `huntress_sync_workflow_id` and load them via rewst.getOrgVariable().
//
// Expected workflow output shape (array):
//   [{ org_id, org_name, huntress_count, psa_quantity,
//      difference, percent_change,
//      psa_agreement_id, psa_line_item_id }]
//
// Sync direction: Huntress is always the source of truth.
// PSA quantity is updated to match Huntress seat count.
// ============================================================

registerPage('huntress-recon', async function(container) {

  // ─────────────────────────────────────────────────────────
  //  WORKFLOW IDs
  //  Paste your Rewst workflow IDs here, or swap these
  //  constants to load from org variables if preferred.
  // ─────────────────────────────────────────────────────────
  const RECON_WORKFLOW_ID = '00000000-0000-0000-0000-000000000012';
  const SYNC_WORKFLOW_ID  = '00000000-0000-0000-0000-000000000013';

  // 5% threshold — rows below this are considered reconciled
  const THRESHOLD_PCT = 5;

  // ─────────────────────────────────────────────────────────
  //  THEME TOKENS
  // ─────────────────────────────────────────────────────────
  const C = {
    page:    '#0a0d14',
    panel:   '#0e1220',
    card:    '#121827',
    surface: '#1c2538',
    border:  '#1e2b3e',
    hover:   '#171f30',
    input:   '#0c1220',

    t1: '#dce8f8',   // primary text
    t2: '#8096b4',   // secondary text
    t3: '#3e526a',   // muted text

    red:      '#f87171',
    redBg:    'rgba(248,113,113,0.10)',
    redBdr:   'rgba(248,113,113,0.25)',
    orange:   '#fbbf24',
    orangeBg: 'rgba(251,191,36,0.10)',
    orangeBdr:'rgba(251,191,36,0.25)',
    green:    '#34d399',
    greenBg:  'rgba(52,211,153,0.10)',
    greenBdr: 'rgba(52,211,153,0.25)',
    blue:     '#60a5fa',
    blueBg:   'rgba(96,165,250,0.10)',
    blueBdr:  'rgba(96,165,250,0.25)',
  };

  // ─────────────────────────────────────────────────────────
  //  STATE
  // ─────────────────────────────────────────────────────────
  let rows       = [];    // current discrepancy rows (filtered by ignore/sync)
  let isLoading  = false;
  let isSyncingAll = false;
  let loadError  = null;

  // ─────────────────────────────────────────────────────────
  //  UTILITIES
  // ─────────────────────────────────────────────────────────
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
    );
  }

  function fmtPct(n) {
    const abs = Math.abs(n);
    const prefix = n > 0 ? '+' : n < 0 ? '' : '';
    return `${prefix}${abs.toFixed(1)}%`;
  }

  function fmtDiff(n) {
    return (n > 0 ? '+' : '') + n;
  }

  // Under-billed = Huntress seats > PSA quantity = MSP losing money = red
  // Over-billed  = PSA quantity > Huntress seats = customer overcharged = orange
  function diffColor(diff) {
    if (diff > 0) return { text: C.red,    bg: C.redBg,    bdr: C.redBdr };
    if (diff < 0) return { text: C.orange, bg: C.orangeBg, bdr: C.orangeBdr };
    return            { text: C.t3,     bg: 'transparent', bdr: C.border };
  }

  function rowId(row) {
    return row.org_id || row.org_name || Math.random().toString(36).slice(2);
  }

  // ─────────────────────────────────────────────────────────
  //  RENDER — SHELL
  // ─────────────────────────────────────────────────────────
  function renderShell() {
    container.innerHTML = '';
    container.style.cssText = `background:${C.page};min-height:100vh;`;

    // Header
    const header = document.createElement('div');
    header.id = 'hr-header';
    header.style.cssText = `
      background:${C.panel};
      border-bottom:1px solid ${C.border};
      padding:20px 32px;
      display:flex;
      align-items:center;
      justify-content:space-between;
      position:sticky;top:0;z-index:20;
    `;
    header.innerHTML = `
      <div style="display:flex;align-items:center;gap:14px;">
        <div style="
          width:38px;height:38px;border-radius:10px;
          background:${C.redBg};border:1px solid ${C.redBdr};
          display:flex;align-items:center;justify-content:center;flex-shrink:0;
        ">
          <span class="material-icons" style="color:${C.red};font-size:20px;">verified_user</span>
        </div>
        <div>
          <div style="color:${C.t1};font-weight:600;font-size:16px;line-height:1.2;">
            Huntress Billing Reconciliation
          </div>
          <div id="hr-subtitle" style="color:${C.t3};font-size:12px;margin-top:2px;">
            Loading…
          </div>
        </div>
      </div>

      <div style="display:flex;align-items:center;gap:10px;">
        <button id="hr-btn-refresh" style="
          display:flex;align-items:center;gap:6px;padding:8px 14px;border-radius:8px;
          background:${C.surface};border:1px solid ${C.border};
          color:${C.t2};font-size:13px;font-weight:500;cursor:pointer;
          transition:background 0.15s,color 0.15s;
        " onmouseover="this.style.background='${C.hover}';this.style.color='${C.t1}'"
           onmouseout="this.style.background='${C.surface}';this.style.color='${C.t2}'">
          <span class="material-icons" style="font-size:16px;">refresh</span>
          Refresh
        </button>

        <button id="hr-btn-sync-all" style="
          display:flex;align-items:center;gap:6px;padding:8px 16px;border-radius:8px;
          background:${C.redBg};border:1px solid ${C.redBdr};
          color:${C.red};font-size:13px;font-weight:600;cursor:pointer;
          transition:background 0.15s,color 0.15s;
        " onmouseover="this.style.background='rgba(248,113,113,0.18)'"
           onmouseout="this.style.background='${C.redBg}'">
          <span class="material-icons" style="font-size:16px;">sync</span>
          Sync All
        </button>
      </div>
    `;
    container.appendChild(header);

    // Body
    const body = document.createElement('div');
    body.id = 'hr-body';
    body.style.cssText = 'padding:32px;max-width:1200px;margin:0 auto;';
    container.appendChild(body);

    // Wire header buttons
    document.getElementById('hr-btn-refresh').addEventListener('click', async () => {
      if (isLoading) return;
      await loadData();
    });

    document.getElementById('hr-btn-sync-all').addEventListener('click', async () => {
      if (isSyncingAll || isLoading || rows.length === 0) return;
      await syncAll();
    });
  }

  // ─────────────────────────────────────────────────────────
  //  RENDER — SUBTITLE
  // ─────────────────────────────────────────────────────────
  function updateSubtitle() {
    const el = document.getElementById('hr-subtitle');
    if (!el) return;
    if (isLoading) {
      el.textContent = 'Loading…';
      return;
    }
    if (loadError) {
      el.style.color = C.red;
      el.textContent = 'Failed to load — check workflow ID and try again';
      return;
    }
    el.style.color = C.t3;
    el.textContent = rows.length === 0
      ? 'All organizations are in sync'
      : `${rows.length} organization${rows.length === 1 ? '' : 's'} with >${THRESHOLD_PCT}% discrepancy`;
  }

  // ─────────────────────────────────────────────────────────
  //  RENDER — SKELETON
  // ─────────────────────────────────────────────────────────
  function renderSkeleton() {
    const body = document.getElementById('hr-body');
    if (!body) return;

    let skeletonRows = '';
    for (let i = 0; i < 5; i++) {
      skeletonRows += `
        <tr>
          <td style="padding:14px 16px;"><div class="hr-shimmer" style="height:14px;width:${120 + (i % 3) * 40}px;"></div></td>
          <td style="padding:14px 16px;"><div class="hr-shimmer" style="height:14px;width:36px;margin:0 auto;"></div></td>
          <td style="padding:14px 16px;"><div class="hr-shimmer" style="height:14px;width:36px;margin:0 auto;"></div></td>
          <td style="padding:14px 16px;"><div class="hr-shimmer" style="height:14px;width:36px;margin:0 auto;"></div></td>
          <td style="padding:14px 16px;"><div class="hr-shimmer" style="height:20px;width:60px;border-radius:20px;margin:0 auto;"></div></td>
          <td style="padding:14px 16px;"><div style="display:flex;gap:8px;justify-content:flex-end;">
            <div class="hr-shimmer" style="height:30px;width:100px;border-radius:6px;"></div>
            <div class="hr-shimmer" style="height:30px;width:70px;border-radius:6px;"></div>
          </div></td>
        </tr>
      `;
    }

    body.innerHTML = `
      <div style="background:${C.card};border:1px solid ${C.border};border-radius:12px;overflow:hidden;">
        <table style="width:100%;border-collapse:collapse;">
          <thead>
            <tr style="border-bottom:1px solid ${C.border};">
              <th style="padding:12px 16px;text-align:left;color:${C.t3};font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;">Organization</th>
              <th style="padding:12px 16px;text-align:center;color:${C.t3};font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;">Huntress</th>
              <th style="padding:12px 16px;text-align:center;color:${C.t3};font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;">PSA Billed</th>
              <th style="padding:12px 16px;text-align:center;color:${C.t3};font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;">Difference</th>
              <th style="padding:12px 16px;text-align:center;color:${C.t3};font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;">% Change</th>
              <th style="padding:12px 16px;text-align:right;color:${C.t3};font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;">Actions</th>
            </tr>
          </thead>
          <tbody>${skeletonRows}</tbody>
        </table>
      </div>
    `;
  }

  // ─────────────────────────────────────────────────────────
  //  RENDER — TABLE
  // ─────────────────────────────────────────────────────────
  function renderTable() {
    const body = document.getElementById('hr-body');
    if (!body) return;

    if (rows.length === 0) {
      renderEmptyState();
      return;
    }

    body.innerHTML = `
      <div style="background:${C.card};border:1px solid ${C.border};border-radius:12px;overflow:hidden;animation:hr-slide-in 0.25s ease;">
        <table style="width:100%;border-collapse:collapse;" id="hr-table">
          <thead>
            <tr style="border-bottom:1px solid ${C.border};">
              <th style="padding:12px 16px;text-align:left;color:${C.t3};font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;">Organization</th>
              <th style="padding:12px 16px;text-align:center;color:${C.t3};font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;">Huntress</th>
              <th style="padding:12px 16px;text-align:center;color:${C.t3};font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;">PSA Billed</th>
              <th style="padding:12px 16px;text-align:center;color:${C.t3};font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;">Difference</th>
              <th style="padding:12px 16px;text-align:center;color:${C.t3};font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;">% Change</th>
              <th style="padding:12px 16px;text-align:right;color:${C.t3};font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;">Actions</th>
            </tr>
          </thead>
          <tbody id="hr-tbody">
          </tbody>
        </table>
      </div>

      <div style="margin-top:16px;display:flex;align-items:center;gap:10px;">
        <div style="width:10px;height:10px;border-radius:2px;background:${C.redBg};border:1px solid ${C.redBdr};"></div>
        <span style="color:${C.t3};font-size:12px;">Under-billed — Huntress seats exceed PSA quantity (MSP losing revenue)</span>
        <span style="color:${C.border};font-size:12px;margin:0 4px;">·</span>
        <div style="width:10px;height:10px;border-radius:2px;background:${C.orangeBg};border:1px solid ${C.orangeBdr};"></div>
        <span style="color:${C.t3};font-size:12px;">Over-billed — PSA quantity exceeds Huntress seats (customer overcharged)</span>
      </div>
    `;

    const tbody = document.getElementById('hr-tbody');
    rows.forEach((row, idx) => renderRow(tbody, row, idx));
  }

  function renderRow(tbody, row, idx) {
    const id = rowId(row);
    const col = diffColor(row.difference || 0);
    const isNegative = (row.difference || 0) < 0;
    const isNoData   = row.huntress_count == null || row.huntress_count === 0;

    const tr = document.createElement('tr');
    tr.id = `hr-row-${id}`;
    tr.style.cssText = `border-bottom:1px solid ${C.border};transition:background 0.12s;`;
    tr.onmouseover = () => { tr.style.background = C.hover; };
    tr.onmouseout  = () => { tr.style.background = ''; };

    // Org name cell
    const tdOrg = document.createElement('td');
    tdOrg.style.cssText = `padding:14px 16px;`;
    tdOrg.innerHTML = `
      <div style="display:flex;align-items:center;gap:10px;">
        <div style="
          width:32px;height:32px;border-radius:8px;flex-shrink:0;
          background:${C.surface};border:1px solid ${C.border};
          display:flex;align-items:center;justify-content:center;
          font-size:12px;font-weight:600;color:${C.t2};
        ">${esc(row.org_name || '?').slice(0, 2).toUpperCase()}</div>
        <div>
          <div style="color:${C.t1};font-size:13px;font-weight:500;">${esc(row.org_name || 'Unknown Org')}</div>
          ${row.org_id ? `<div style="color:${C.t3};font-size:11px;font-family:monospace;">${esc(row.org_id.slice(0, 8))}…</div>` : ''}
        </div>
      </div>
    `;

    // Huntress seats
    const tdHuntress = document.createElement('td');
    tdHuntress.style.cssText = 'padding:14px 16px;text-align:center;';
    if (isNoData) {
      tdHuntress.innerHTML = `<span style="color:${C.orange};font-size:12px;font-weight:500;">⚠ No data</span>`;
    } else {
      tdHuntress.innerHTML = `<span style="color:${C.t1};font-size:14px;font-weight:600;">${row.huntress_count}</span>`;
    }

    // PSA quantity
    const tdPsa = document.createElement('td');
    tdPsa.style.cssText = 'padding:14px 16px;text-align:center;';
    tdPsa.innerHTML = `<span style="color:${C.t2};font-size:14px;">${row.psa_quantity ?? '—'}</span>`;

    // Difference
    const tdDiff = document.createElement('td');
    tdDiff.style.cssText = 'padding:14px 16px;text-align:center;';
    if (!isNoData) {
      const diffAbs = Math.abs(row.difference || 0);
      const isBig = diffAbs >= 10;
      tdDiff.innerHTML = `
        <span style="color:${col.text};font-size:14px;${isBig ? 'font-weight:700;' : 'font-weight:500;'}">
          ${fmtDiff(row.difference || 0)}
        </span>
      `;
    } else {
      tdDiff.innerHTML = `<span style="color:${C.t3};">—</span>`;
    }

    // % Change
    const tdPct = document.createElement('td');
    tdPct.style.cssText = 'padding:14px 16px;text-align:center;';
    if (!isNoData) {
      tdPct.innerHTML = `
        <span style="
          display:inline-block;padding:3px 10px;border-radius:20px;
          background:${col.bg};border:1px solid ${col.bdr};
          color:${col.text};font-size:12px;font-weight:600;
        ">${fmtPct(row.percent_change || 0)}</span>
      `;
    } else {
      tdPct.innerHTML = `
        <span style="
          display:inline-block;padding:3px 10px;border-radius:20px;
          background:${C.orangeBg};border:1px solid ${C.orangeBdr};
          color:${C.orange};font-size:12px;font-weight:600;
        ">No data</span>
      `;
    }

    // Actions
    const tdActions = document.createElement('td');
    tdActions.style.cssText = 'padding:14px 16px;text-align:right;';
    tdActions.innerHTML = `
      <div style="display:flex;align-items:center;gap:8px;justify-content:flex-end;" id="hr-actions-${id}">
        <button id="hr-sync-${id}" style="
          display:flex;align-items:center;gap:5px;padding:7px 14px;border-radius:7px;
          background:${C.redBg};border:1px solid ${C.redBdr};
          color:${C.red};font-size:12px;font-weight:600;cursor:pointer;
          transition:background 0.12s;white-space:nowrap;
        " onmouseover="this.style.background='rgba(248,113,113,0.18)'"
           onmouseout="this.style.background='${C.redBg}'">
          <span class="material-icons" style="font-size:14px;">sync</span>
          Sync to PSA
        </button>
        <button id="hr-ignore-${id}" style="
          display:flex;align-items:center;gap:5px;padding:7px 12px;border-radius:7px;
          background:${C.surface};border:1px solid ${C.border};
          color:${C.t3};font-size:12px;font-weight:500;cursor:pointer;
          transition:background 0.12s,color 0.12s;white-space:nowrap;
        " onmouseover="this.style.background='${C.hover}';this.style.color='${C.t2}'"
           onmouseout="this.style.background='${C.surface}';this.style.color='${C.t3}'">
          <span class="material-icons" style="font-size:14px;">close</span>
          Ignore
        </button>
      </div>
    `;

    tr.appendChild(tdOrg);
    tr.appendChild(tdHuntress);
    tr.appendChild(tdPsa);
    tr.appendChild(tdDiff);
    tr.appendChild(tdPct);
    tr.appendChild(tdActions);
    tbody.appendChild(tr);

    // Wire buttons
    document.getElementById(`hr-sync-${id}`).addEventListener('click', async () => {
      await syncRow(row);
    });
    document.getElementById(`hr-ignore-${id}`).addEventListener('click', () => {
      ignoreRow(id, row.org_name);
    });
  }

  // ─────────────────────────────────────────────────────────
  //  RENDER — EMPTY STATE
  // ─────────────────────────────────────────────────────────
  function renderEmptyState() {
    const body = document.getElementById('hr-body');
    if (!body) return;
    body.innerHTML = `
      <div style="
        background:${C.card};border:1px solid ${C.greenBdr};border-radius:12px;
        padding:56px 32px;text-align:center;animation:hr-slide-in 0.25s ease;
      ">
        <div style="
          width:56px;height:56px;border-radius:14px;
          background:${C.greenBg};border:1px solid ${C.greenBdr};
          display:flex;align-items:center;justify-content:center;
          margin:0 auto 20px;
        ">
          <span class="material-icons" style="color:${C.green};font-size:28px;">check_circle</span>
        </div>
        <div style="color:${C.t1};font-size:18px;font-weight:600;margin-bottom:8px;">
          All organizations are in sync
        </div>
        <div style="color:${C.t3};font-size:14px;max-width:380px;margin:0 auto;">
          No discrepancies greater than ${THRESHOLD_PCT}% found between Huntress seat counts and PSA billed quantities.
        </div>
      </div>
    `;
  }

  // ─────────────────────────────────────────────────────────
  //  RENDER — ERROR STATE
  // ─────────────────────────────────────────────────────────
  function renderErrorState(msg) {
    const body = document.getElementById('hr-body');
    if (!body) return;
    body.innerHTML = `
      <div style="
        background:${C.card};border:1px solid ${C.redBdr};border-radius:12px;
        padding:40px 32px;text-align:center;animation:hr-slide-in 0.25s ease;
      ">
        <div style="
          width:52px;height:52px;border-radius:14px;
          background:${C.redBg};border:1px solid ${C.redBdr};
          display:flex;align-items:center;justify-content:center;
          margin:0 auto 16px;
        ">
          <span class="material-icons" style="color:${C.red};font-size:26px;">error_outline</span>
        </div>
        <div style="color:${C.t1};font-size:16px;font-weight:600;margin-bottom:8px;">
          Failed to load reconciliation data
        </div>
        <div style="color:${C.t3};font-size:13px;max-width:460px;margin:0 auto 20px;">
          ${esc(msg || 'Workflow execution failed. Check that the workflow ID is correct and the workflow has a Generic trigger configured.')}
        </div>
        <button onclick="document.getElementById('hr-btn-refresh').click()" style="
          padding:9px 20px;border-radius:8px;
          background:${C.redBg};border:1px solid ${C.redBdr};
          color:${C.red};font-size:13px;font-weight:600;cursor:pointer;
        ">Try Again</button>
      </div>
    `;
  }

  // ─────────────────────────────────────────────────────────
  //  DATA — LOAD RECONCILIATION DATA
  // ─────────────────────────────────────────────────────────
  async function loadData() {
    isLoading = true;
    loadError = null;
    updateSubtitle();
    renderSkeleton();

    try {
      const result = await rewst.runWorkflowSmart(RECON_WORKFLOW_ID);

      // The workflow should return its discrepancy array in result.output.
      // Common shapes: result.output (object), result.output.discrepancies (array),
      // or result.output directly as an array. We handle all three.
      let data = result?.output;
      if (data && !Array.isArray(data)) {
        // Try common nested keys
        data = data.discrepancies || data.results || data.rows || data.data || Object.values(data)[0];
      }

      if (!Array.isArray(data)) {
        throw new Error('Workflow did not return a recognizable array. Check the workflow output shape.');
      }

      // Filter client-side as a safety net (workflow should already filter, but belt-and-suspenders)
      rows = data.filter(r => {
        if (r.huntress_count == null || r.huntress_count === 0) return true;  // always show no-data
        return Math.abs(r.percent_change || 0) >= THRESHOLD_PCT;
      });

      isLoading = false;
      updateSubtitle();
      renderTable();

    } catch (err) {
      console.error('[HuntressRecon] loadData failed:', err);
      isLoading = false;
      loadError = err.message || 'Unknown error';
      updateSubtitle();
      renderErrorState(loadError);
    }
  }

  // ─────────────────────────────────────────────────────────
  //  DATA — SYNC SINGLE ROW
  // ─────────────────────────────────────────────────────────
  async function syncRow(row) {
    const id = rowId(row);
    const syncBtn   = document.getElementById(`hr-sync-${id}`);
    const ignoreBtn = document.getElementById(`hr-ignore-${id}`);

    // Disable both buttons and show spinner
    if (syncBtn) {
      syncBtn.disabled = true;
      syncBtn.style.opacity = '0.5';
      syncBtn.style.cursor  = 'default';
      syncBtn.innerHTML = `
        <span class="material-icons" style="font-size:14px;animation:hr-spin 0.7s linear infinite;">refresh</span>
        Syncing…
      `;
    }
    if (ignoreBtn) {
      ignoreBtn.disabled = true;
      ignoreBtn.style.opacity = '0.5';
      ignoreBtn.style.cursor  = 'default';
    }

    try {
      await rewst.runWorkflowSmart(SYNC_WORKFLOW_ID, {
        org_id:           row.org_id,
        psa_agreement_id: row.psa_agreement_id,
        psa_line_item_id: row.psa_line_item_id,
        new_quantity:     row.huntress_count,
      });

      // Remove row from state and DOM
      rows = rows.filter(r => rowId(r) !== id);
      const tr = document.getElementById(`hr-row-${id}`);
      if (tr) {
        tr.style.transition = 'opacity 0.2s,transform 0.2s';
        tr.style.opacity    = '0';
        tr.style.transform  = 'translateX(10px)';
        setTimeout(() => { tr.remove(); checkEmpty(); }, 220);
      }

      RewstDOM.showSuccess(`${row.org_name || 'Org'} synced — PSA updated to ${row.huntress_count} seats`);
      updateSubtitle();

    } catch (err) {
      console.error('[HuntressRecon] syncRow failed:', err);
      RewstDOM.showError(`Sync failed for ${row.org_name || 'org'}: ${err.message || 'Unknown error'}`);

      // Re-enable buttons
      if (syncBtn) {
        syncBtn.disabled = false;
        syncBtn.style.opacity = '1';
        syncBtn.style.cursor  = 'pointer';
        syncBtn.innerHTML = `<span class="material-icons" style="font-size:14px;">sync</span> Sync to PSA`;
      }
      if (ignoreBtn) {
        ignoreBtn.disabled = false;
        ignoreBtn.style.opacity = '1';
        ignoreBtn.style.cursor  = 'pointer';
      }
    }
  }

  // ─────────────────────────────────────────────────────────
  //  DATA — IGNORE ROW (session-only)
  // ─────────────────────────────────────────────────────────
  function ignoreRow(id, orgName) {
    rows = rows.filter(r => rowId(r) !== id);
    const tr = document.getElementById(`hr-row-${id}`);
    if (tr) {
      tr.style.transition = 'opacity 0.2s,transform 0.2s';
      tr.style.opacity    = '0';
      tr.style.transform  = 'translateX(-10px)';
      setTimeout(() => { tr.remove(); checkEmpty(); }, 220);
    }
    RewstDOM.showInfo(`${orgName || 'Org'} dismissed for this session`);
    updateSubtitle();
  }

  // ─────────────────────────────────────────────────────────
  //  DATA — SYNC ALL
  // ─────────────────────────────────────────────────────────
  async function syncAll() {
    if (rows.length === 0) return;
    isSyncingAll = true;

    const syncAllBtn = document.getElementById('hr-btn-sync-all');
    if (syncAllBtn) {
      syncAllBtn.disabled = true;
      syncAllBtn.style.opacity = '0.5';
      syncAllBtn.style.cursor  = 'default';
      syncAllBtn.innerHTML = `
        <span class="material-icons" style="font-size:16px;animation:hr-spin 0.7s linear infinite;">refresh</span>
        Syncing…
      `;
    }

    const toSync = [...rows];
    let succeeded = 0;
    let failed    = 0;

    for (const row of toSync) {
      try {
        await syncRow(row);
        succeeded++;
      } catch (e) {
        failed++;
      }
      // Small gap between calls to avoid hammering the PSA API
      await new Promise(r => setTimeout(r, 400));
    }

    isSyncingAll = false;
    if (syncAllBtn) {
      syncAllBtn.disabled = false;
      syncAllBtn.style.opacity = '1';
      syncAllBtn.style.cursor  = 'pointer';
      syncAllBtn.innerHTML = `<span class="material-icons" style="font-size:16px;">sync</span> Sync All`;
    }

    if (failed === 0) {
      RewstDOM.showSuccess(`All ${succeeded} org${succeeded === 1 ? '' : 's'} synced successfully`);
    } else {
      RewstDOM.showWarning(`${succeeded} synced, ${failed} failed — check errors above`, 6000);
    }
  }

  // ─────────────────────────────────────────────────────────
  //  HELPERS
  // ─────────────────────────────────────────────────────────
  function checkEmpty() {
    if (rows.length === 0) {
      renderEmptyState();
      updateSubtitle();
    }
  }

  // ─────────────────────────────────────────────────────────
  //  BOOT
  // ─────────────────────────────────────────────────────────
  renderShell();
  await loadData();
});
