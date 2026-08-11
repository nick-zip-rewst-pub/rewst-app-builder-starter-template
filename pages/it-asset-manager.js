// ============================================================
// HALOPSA ASSET MANAGER
//
// Operational dashboard for HaloPSA assets: search/sort/group,
// filter by status/type/site/assignment, and edit status,
// assigned user, and notes from a detail drawer. Protected
// fields (serial number, model, manufacturer, asset type, site,
// warranty dates) are always read-only.
//
// Data flow:
//   loadAll()           → runs Get Asset Statuses + Get Client Assets +
//                          Get Client Users in parallel, normalizes output
//   refreshAssetsOnly() → re-runs just Get Client Assets after a save
//   _handleSaveAsset()  → runs Update Asset with the Halo payload shape
//
// Workflow output shapes are normalized defensively — Rewst can wrap
// a workflow's output under different keys depending on how the
// workflow assembles its response (output.assets, output.clientAssets,
// etc). See extractArray().
//
// Status-driven assignment rules (see isActiveStatus / isClientStockOrEnRoute):
//   - A status named exactly "Active" requires an assigned user.
//   - Any status containing "Client Stock" or "En-Route" clears
//     assignment and sends users: [].
//   - All other statuses allow an optional user assignment.
// These are the ONLY places status names are matched by string —
// every other part of the UI (badges, metrics, grouping) reuses
// these same three predicates instead of hardcoding new checks.
// ============================================================

registerPage('assets', async function(container) {

  // ─────────────────────────────────────────────────────────
  //  WORKFLOW IDs
  // ─────────────────────────────────────────────────────────
  const WORKFLOW_IDS = {
    GET_ASSET_STATUSES: '00000000-0000-0000-0000-000000000002',
    GET_CLIENT_ASSETS:  '00000000-0000-0000-0000-000000000003',
    GET_CLIENT_USERS:   '00000000-0000-0000-0000-000000000004',
    UPDATE_ASSET:       '00000000-0000-0000-0000-000000000005',
  };

  // Real observed shape for Get Client Users nests the record array under
  // `halo_users_result.users` (confirmed from a live test execution) — the
  // flat 'users' key is kept as a fallback in case that ever changes.
  // Get Client Assets / Get Asset Statuses haven't been confirmed live yet,
  // so the analogous "halo_*_result.*" nesting is included as a best guess
  // alongside the flat keys; extractArray()'s boilerplate-aware fallback
  // scan covers us either way.
  const PREFERRED_KEYS = {
    statuses: ['halo_asset_statuses_result.statuses', 'halo_statuses_result.statuses', 'statuses', 'assetStatuses', 'asset_statuses'],
    assets:   ['halo_client_assets_result.assets', 'halo_assets_result.assets', 'assets', 'clientAssets', 'client_assets'],
    users:    ['halo_users_result.users', 'halo_client_users_result.users', 'users', 'clientUsers', 'client_users', 'contacts'],
  };

  // ─────────────────────────────────────────────────────────
  //  STATE
  // ─────────────────────────────────────────────────────────
  const AssetState = {
    selectedOrg: null,         // { id, name, ... } — the customer (Rewst org) currently in view
    customers: [],             // managed organizations, loaded once for the picker
    statuses: [],
    statusById: {},
    sortedStatuses: [],
    statusSortKeys: {},
    assets: [],
    users: [],
    search: '',
    groupBy: 'none',           // 'none' | 'status' | 'type' | 'site'
    filters: {
      status: new Set(),
      type: new Set(),
      site: new Set(),
      client: new Set(),
      assignedTo: new Set(),   // specific username strings, plus the literal 'Unassigned'
      warranty: new Set(),     // 'In Warranty' | 'Expiring Soon' | 'Expired' | 'No Warranty Data'
      dataQuality: new Set(),  // 'Missing Site' | 'Missing Type' | 'Unresolved Status' — OR semantics
    },
    isLoading: false,
  };

  // ─────────────────────────────────────────────────────────
  //  ORG-SCOPED WORKFLOW EXECUTION
  //
  // This app is a single top-level tool Acme employees use across
  // every managed customer — it is NOT deployed per-customer. All four
  // workflows use an "Always Pass" (generic) trigger with one org
  // instance per customer; there is no workflow *input* for "which
  // customer" (confirmed live: testing with a customer selected in
  // Rewst's Test UI still shows a blank input — the org selection there
  // is choosing a trigger org-instance, not filling an input field).
  //
  // So instead of rewst.runWorkflowSmart(), which auto-picks "the first
  // enabled trigger with an org instance matching the *logged-in* org"
  // (always Acme here, never the customer being managed), we resolve
  // the trigger instance for the SELECTED customer explicitly — same
  // pattern as askBrain() in pages/it-troubleshooting.js.
  // ─────────────────────────────────────────────────────────
  async function runWorkflowForOrg(workflowId, orgId, inputData = {}, options = {}) {
    if (!orgId) throw new Error('No customer selected — pick a customer before running this workflow.');
    const triggers = await rewst.getWorkflowTriggers(workflowId);
    if (!triggers || triggers.length === 0) {
      throw new Error('This workflow has no triggers configured.');
    }
    let trigger = null, instance = null;
    for (const t of triggers) {
      if (!t.enabled) continue;
      const inst = (t.orgInstances || []).find(i => i.orgId === orgId);
      if (inst) { trigger = t; instance = inst; break; }
    }
    if (!trigger || !instance) {
      throw new Error('This workflow isn\'t activated for the selected customer yet — ask whoever manages it to enable the trigger for that org.');
    }
    // orgId here is the fix for "always loads the same (logged-in org's)
    // data regardless of which customer is selected" — runWorkflowWithTrigger
    // previously had no way to know the trigger instance it was given
    // belonged to a DIFFERENT org than the one this session is logged in
    // as, so it silently executed everything under the logged-in org's
    // context. See zip-graphql-js-lib-v2-optimized.js's runWorkflowWithTrigger
    // / _executeWithTrigger / _waitForCompletion / getExecutionStatus.
    return await rewst.runWorkflowWithTrigger(instance.id, trigger.id, inputData, { ...options, orgId });
  }

  // Retry wrapper for the empty-on-first-load-only symptom seen with
  // runWorkflowWithTrigger: the execution's status can flip to
  // COMPLETED/SUCCESS a moment before its output payload is fully
  // queryable, so the very next fetch can come back empty even though the
  // execution truly succeeded (confirmed in Rewst's own execution history
  // both times) — a reload minutes later always finds the fully-settled
  // output. isEmptyFn inspects the raw workflow result and returns true if
  // it looks like this race, not a genuinely-empty dataset — retrying a
  // second time after a short pause has been enough to see it resolve.
  async function runWorkflowForOrgRetryingEmpty(workflowId, orgId, isEmptyFn, { retries = 1, delayMs = 1800 } = {}) {
    let lastValue = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      lastValue = await runWorkflowForOrg(workflowId, orgId);
      if (!isEmptyFn(lastValue)) return lastValue;
      if (attempt < retries) {
        console.warn(`[AssetManager] Workflow ${workflowId} returned no usable data on attempt ${attempt + 1}/${retries + 1} — retrying after ${delayMs}ms (execution output may not have been fully settled yet).`);
        await new Promise(r => setTimeout(r, delayMs));
      }
    }
    return lastValue;
  }

  // ─────────────────────────────────────────────────────────
  //  BADGE TOKENS (self-contained — see CLAUDE.md Badge Token System)
  // ─────────────────────────────────────────────────────────
  const BADGE_STYLES = {
    teal:     'color: var(--badge-teal-text);     background-color: var(--badge-teal-bg);',
    fandango: 'color: var(--badge-fandango-text); background-color: var(--badge-fandango-bg);',
    orange:   'color: var(--badge-orange-text);   background-color: var(--badge-orange-bg);',
    success:  'color: var(--badge-success-text);  background-color: var(--badge-success-bg);',
    error:    'color: var(--badge-error-text);    background-color: var(--badge-error-bg);',
    gray:     'color: var(--badge-gray-text);     background-color: var(--badge-gray-bg);',
  };

  function _badge(text, colorKey) {
    if (text === null || text === undefined || text === '') return '';
    const style = BADGE_STYLES[colorKey] || BADGE_STYLES.gray;
    return `<span class="badge" style="${style}">${esc(text)}</span>`;
  }

  // ─────────────────────────────────────────────────────────
  //  UTILITIES
  // ─────────────────────────────────────────────────────────
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
    );
  }

  function fmtDate(v) {
    if (!v) return null;
    const d = new Date(v);
    if (isNaN(d.getTime())) return String(v);
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  // Defensive output normalization — Rewst workflow output can be wrapped
  // under different keys (output.assets, output.clientAssets, or nested
  // further under a workflow-named result key like output.halo_users_result.users),
  // AND it always carries Rewst's own execution-context boilerplate
  // (organization, trigger_instance, rewst, etc) plus, for any workflow
  // that doubles as a form dropdown source, a generic decoy
  // `options: [{label,value}]` array. A naive "first array found anywhere"
  // scan reliably grabs the wrong thing — trigger_instance.trigger alone
  // carries three ALWAYS-EMPTY arrays (pack_overrides/vars/org_instances)
  // that get matched before the real data is ever reached. So: try exact
  // (optionally dotted) preferred keys first, then fall back to a scan
  // that skips known boilerplate/decoy keys and prefers a non-empty array
  // over an empty one.
  const REWST_CONTEXT_KEYS = ['organization', 'sentry_trace', 'user', 'execution_id', 'originating_execution_id', 'rewst', 'trigger_instance', 'options'];

  function _getByPath(obj, path) {
    return path.split('.').reduce((acc, key) => (acc && typeof acc === 'object') ? acc[key] : undefined, obj);
  }

  function _collectArrays(value, depth, skipKeys, out) {
    if (!value || typeof value !== 'object' || depth < 0) return;
    for (const key of Object.keys(value)) {
      if (skipKeys.includes(key)) continue;
      const v = value[key];
      if (Array.isArray(v)) out.push(v);
      else if (v && typeof v === 'object') _collectArrays(v, depth - 1, skipKeys, out);
    }
  }

  function _firstArray(value, depth, skipKeys = []) {
    if (Array.isArray(value)) return value;
    const found = [];
    _collectArrays(value, depth, skipKeys, found);
    if (found.length === 0) return null;
    return found.find(a => a.length > 0) || found[0]; // prefer a non-empty array over an incidental empty one
  }

  function extractArray(result, preferredKeys = []) {
    const data = result && result.output !== undefined ? result.output : result;
    if (Array.isArray(data)) return data;
    if (data && typeof data === 'object') {
      for (const key of preferredKeys) {
        const val = key.includes('.') ? _getByPath(data, key) : data[key];
        if (Array.isArray(val)) return val;
      }
    }
    return _firstArray(data, 3, REWST_CONTEXT_KEYS) || [];
  }

  // Last-resort fallback specifically for Get Client Users: some workflows'
  // declared Output only maps a dropdown-source `options: [{label,value}]`
  // array, never exposing the fuller user record (site_id, client_id, etc)
  // that gets computed internally but isn't wired into the Output schema.
  // extractArray() deliberately treats `options` as a decoy (see
  // REWST_CONTEXT_KEYS) so it doesn't shadow real data when real data
  // exists — but if nothing else was found, `options` IS all we have, so
  // use it rather than leaving the Assigned User field completely empty.
  // cleanUserForHalo() already falls back to the asset's own site/client
  // context for anything these bare {id,name} records don't carry.
  function usersFromOptionsFallback(rawOutput) {
    const opts = rawOutput && Array.isArray(rawOutput.options) ? rawOutput.options : null;
    if (!opts || opts.length === 0) return [];
    return opts
      .filter(o => o && o.label)
      .map(o => ({ id: (o.value !== '' && !isNaN(Number(o.value))) ? Number(o.value) : o.value, name: o.label }));
  }

  // ─────────────────────────────────────────────────────────
  //  STATUS NAME PREDICATES — the single source of truth for
  //  every place status names drive behavior in this app.
  // ─────────────────────────────────────────────────────────
  function isActiveStatus(name) {
    return String(name || '').trim().toLowerCase() === 'active';
  }
  function isClientStockOrEnRoute(name) {
    const n = String(name || '').toLowerCase();
    return n.includes('client stock') || n.replace(/[\s-]/g, '').includes('enroute');
  }
  function isBrokenOrMissing(name) {
    const n = String(name || '').toLowerCase();
    return n.includes('broken') || n.includes('missing');
  }
  function colorForStatus(name) {
    if (isActiveStatus(name)) return 'success';
    if (isClientStockOrEnRoute(name)) return 'gray';
    if (isBrokenOrMissing(name)) return 'error';
    return 'teal';
  }
  function statusNameFor(asset) {
    const s = AssetState.statusById[asset.status_id];
    if (s) return s.name;
    return asset.status_id != null ? `Status #${asset.status_id}` : 'Unknown';
  }

  // The value Halo actually round-trips through an asset's status_id field
  // — confirmed live to be lookupid, not id, on at least some statuses
  // (the status dropdown was pre-selecting nothing because its options were
  // built from s.id while asset.status_id was a lookupid). Falls back to
  // id for any status missing a lookupid. Every place that builds status
  // dropdown options or needs to compare against asset.status_id should
  // go through this so the value space stays consistent both for
  // pre-selecting the current status AND for what gets sent back on save.
  function _statusValueFor(s) {
    return String(s.lookupid != null ? s.lookupid : s.id);
  }

  // ─────────────────────────────────────────────────────────
  //  WARRANTY + DATA QUALITY (drive the Warranty / Data Quality filters)
  // ─────────────────────────────────────────────────────────
  const WARRANTY_SOON_DAYS = 60;

  function warrantyStatusFor(asset) {
    if (!asset.warranty_end) return 'No Warranty Data';
    const end = new Date(asset.warranty_end);
    if (isNaN(end.getTime())) return 'No Warranty Data';
    const daysLeft = (end.getTime() - Date.now()) / 86400000;
    if (daysLeft < 0) return 'Expired';
    if (daysLeft <= WARRANTY_SOON_DAYS) return 'Expiring Soon';
    return 'In Warranty';
  }

  function dataQualityFlagsFor(asset) {
    const flags = [];
    if (!asset.site_name) flags.push('Missing Site');
    if (!asset.assettype_name) flags.push('Missing Type');
    const name = statusNameFor(asset);
    if (name === 'Unknown' || name.startsWith('Status #')) flags.push('Unresolved Status');
    return flags;
  }

  // ─────────────────────────────────────────────────────────
  //  USER HELPERS
  // ─────────────────────────────────────────────────────────
  function userDisplayName(u) {
    return u.name || [u.firstname, u.surname].filter(Boolean).join(' ') || u.emailaddress || u.email || 'Unknown User';
  }
  function isUserInactive(u) {
    if (typeof u.inactive === 'boolean') return u.inactive;
    if (typeof u.active === 'boolean') return !u.active;
    return false;
  }

  // Build the exact Halo user shape the Update Asset workflow expects,
  // falling back to the asset's own site/client context for any field
  // a slimmer user record (e.g. a simplified contact shape) is missing.
  // Never accepts free text — only ever called with a full user object
  // the tech explicitly selected from the Get Client Users list.
  function cleanUserForHalo(u, asset) {
    const pick = (val, fallback) => (val !== undefined && val !== null && val !== '') ? val : fallback;
    return {
      id: pick(u.id, null),
      name: pick(u.name, userDisplayName(u)),
      site_id: pick(u.site_id, asset.site_id),
      site_id_int: pick(u.site_id_int, pick(u.site_id, asset.site_id)),
      site_name: pick(u.site_name, asset.site_name),
      client_name: pick(u.client_name, asset.client_name),
      use: pick(u.use, 'user'),
      key: pick(u.key, u.id),
      table: pick(u.table, 4),
      client_id: pick(u.client_id, asset.client_id),
    };
  }

  // ─────────────────────────────────────────────────────────
  //  ASSET NORMALIZATION + FILTERING
  // ─────────────────────────────────────────────────────────
  function normalizeAsset(a) {
    return {
      ...a,
      status_id: a.status_id != null ? Number(a.status_id) : a.status_id,
      site_id: a.site_id != null ? Number(a.site_id) : a.site_id,
      client_id: a.client_id != null ? Number(a.client_id) : a.client_id,
    };
  }

  function searchMatches(a, q) {
    const hay = [a.inventory_number, a.key_field, a.key_field2, a.key_field3, a.username, a.client_name, a.site_name, a.assettype_name, statusNameFor(a)]
      .filter(Boolean).join(' ').toLowerCase();
    return hay.includes(q);
  }

  function getFilteredAssets() {
    const q = AssetState.search;
    return AssetState.assets.filter(a => {
      if (q && !searchMatches(a, q)) return false;
      if (AssetState.filters.status.size && !AssetState.filters.status.has(statusNameFor(a))) return false;
      if (AssetState.filters.type.size && !AssetState.filters.type.has(a.assettype_name || '')) return false;
      if (AssetState.filters.site.size && !AssetState.filters.site.has(a.site_name || '')) return false;
      if (AssetState.filters.client.size && !AssetState.filters.client.has(a.client_name || '')) return false;
      if (AssetState.filters.assignedTo.size) {
        const who = a.username || 'Unassigned';
        if (!AssetState.filters.assignedTo.has(who)) return false;
      }
      if (AssetState.filters.warranty.size && !AssetState.filters.warranty.has(warrantyStatusFor(a))) return false;
      if (AssetState.filters.dataQuality.size) {
        const flags = dataQualityFlagsFor(a);
        if (!flags.some(f => AssetState.filters.dataQuality.has(f))) return false;
      }
      return true;
    });
  }

  // ─────────────────────────────────────────────────────────
  //  METRICS
  // ─────────────────────────────────────────────────────────
  function computeMetrics(assets) {
    let active = 0, clientStock = 0, assigned = 0, brokenMissing = 0;
    assets.forEach(a => {
      const name = statusNameFor(a);
      if (isActiveStatus(name)) active++;
      if (name.toLowerCase().includes('client stock')) clientStock++;
      if (a.username) assigned++;
      if (isBrokenOrMissing(name)) brokenMissing++;
    });
    return { total: assets.length, active, clientStock, assigned, brokenMissing };
  }

  function renderMetrics() {
    const el = document.getElementById('am-metrics');
    if (!el) return;
    const m = computeMetrics(AssetState.assets);
    el.innerHTML = '';
    const cards = [
      { title: 'Total Assets',      value: m.total,        icon: 'inventory_2',    color: 'teal',    cardClass: 'card-accent-teal' },
      { title: 'Active',            value: m.active,       icon: 'check_circle',   color: 'success', cardClass: 'card-accent-success' },
      { title: 'Client Stock',      value: m.clientStock,  icon: 'inventory',      color: 'fandango', cardClass: 'card-accent-fandango' },
      { title: 'Assigned',         value: m.assigned,      icon: 'person',         color: 'bask',     cardClass: 'card-accent-bask' },
      { title: 'Broken / Missing',  value: m.brokenMissing, icon: 'report_problem', color: 'error',    cardClass: 'card-accent-error' },
    ];
    cards.forEach(c => {
      el.appendChild(RewstDOM.createMetricCard({
        title: c.title,
        value: String(c.value),
        icon: c.icon,
        color: c.color,
        solidBackground: false,
        cardClass: c.cardClass,
      }));
    });
  }

  // ─────────────────────────────────────────────────────────
  //  TABLE (shared builder — used for the flat view and for
  //  each group's table when grouping is active)
  // ─────────────────────────────────────────────────────────
  function buildAssetTable(assets, opts = {}) {
    const rows = assets.map(a => ({
      id: a.id,
      inventory_number: a.inventory_number || '(no tag)',
      client_name: a.client_name || '—',
      site_name: a.site_name || '—',
      assettype_name: a.assettype_name || '—',
      _status_name: statusNameFor(a),
      username: a.username || '',
      _actions: a.id,
    }));

    const table = RewstDOM.createTable(rows, {
      columns: ['inventory_number', 'client_name', 'site_name', 'assettype_name', '_status_name', 'username', '_actions'],
      headers: {
        inventory_number: 'Asset',
        client_name: 'Client',
        site_name: 'Site',
        assettype_name: 'Type',
        _status_name: 'Status',
        username: 'Assigned To',
        _actions: '',
      },
      transforms: {
        inventory_number: (v, row) => `<button type="button" class="font-medium text-rewst-teal hover:underline text-left" data-open-asset="${row.id}">${esc(v)}</button>`,
        _status_name: (v) => _badge(v, colorForStatus(v)),
        username: (v) => v ? esc(v) : '<span class="text-rewst-gray italic">Unassigned</span>',
        _actions: (v, row) => `<button type="button" class="p-1 text-rewst-gray hover:text-rewst-teal transition-colors" data-open-asset="${row.id}" title="View / edit"><span class="material-icons" style="font-size:20px;">chevron_right</span></button>`,
      },
      searchable: false,   // handled by the page-level search box so it also drives grouped views
      sortable: true,
      defaultSort: { column: 'inventory_number', direction: 'asc' },
      sortKeys: { _status_name: AssetState.statusSortKeys },
      pagination: opts.pagination || 25,
      paginationOptions: [10, 25, 50, 100],
    });

    table.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-open-asset]');
      if (!btn) return;
      const asset = AssetState.assets.find(a => String(a.id) === String(btn.dataset.openAsset));
      if (asset) _openAssetDrawer(asset);
    });

    return table;
  }

  // ─────────────────────────────────────────────────────────
  //  BODY — flat table or grouped sections
  // ─────────────────────────────────────────────────────────
  function renderBody() {
    const bodyEl = document.getElementById('am-body');
    if (!bodyEl) return;
    bodyEl.innerHTML = '';

    if (AssetState.assets.length === 0) {
      // Distinguish "this customer genuinely has zero assets" from "Get
      // Client Assets ran but extractArray() didn't recognize the shape" —
      // dump the raw output directly on-page so that's never a guessing
      // game (same pattern as the Assigned User field's raw-output dump).
      renderEmptyState(bodyEl, 'No assets found.', { rawOutput: AssetState.lastAssetsRawOutput });
      return;
    }

    const filtered = getFilteredAssets();
    if (filtered.length === 0) {
      renderEmptyState(bodyEl, 'No assets match your search or filters.');
      return;
    }

    if (AssetState.groupBy === 'none') {
      const wrap = document.createElement('div');
      wrap.className = 'am-table-wrap card p-0 overflow-hidden';
      wrap.appendChild(buildAssetTable(filtered, { pagination: 25 }));
      bodyEl.appendChild(wrap);
      return;
    }

    renderGrouped(bodyEl, filtered, AssetState.groupBy);
  }

  function renderGrouped(bodyEl, assets, groupField) {
    let buckets = [];

    if (groupField === 'status') {
      const byName = new Map();
      AssetState.sortedStatuses.forEach(s => byName.set(s.name, []));
      const unknown = [];
      assets.forEach(a => {
        const name = statusNameFor(a);
        if (byName.has(name)) byName.get(name).push(a);
        else unknown.push(a);
      });
      buckets = [...byName.entries()].map(([label, items]) => ({ label, items })).filter(b => b.items.length > 0);
      if (unknown.length) buckets.push({ label: 'Unknown Status', items: unknown });
    } else if (groupField === 'type') {
      buckets = _bucketBy(assets, a => a.assettype_name || 'Uncategorized', 'Uncategorized');
    } else if (groupField === 'site') {
      buckets = _bucketBy(assets, a => a.site_name || 'Unassigned Site', 'Unassigned Site');
    }

    buckets.forEach(b => {
      const section = document.createElement('div');
      section.className = 'mb-6';
      const header = document.createElement('div');
      header.className = 'flex items-center gap-2 mb-2';
      header.innerHTML = `<h3 class="text-sm font-semibold text-rewst-black dark:text-white">${esc(b.label)}</h3><span class="badge badge-gray">${b.items.length}</span>`;
      section.appendChild(header);

      const wrap = document.createElement('div');
      wrap.className = 'am-table-wrap card p-0 overflow-hidden';
      wrap.appendChild(buildAssetTable(b.items, { pagination: 10 }));
      section.appendChild(wrap);

      bodyEl.appendChild(section);
    });
  }

  function _bucketBy(assets, keyFn, catchAllLabel) {
    const map = new Map();
    assets.forEach(a => {
      const key = keyFn(a);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(a);
    });
    return [...map.entries()]
      .sort((a, b) => {
        if (a[0] === catchAllLabel) return 1;
        if (b[0] === catchAllLabel) return -1;
        return a[0].localeCompare(b[0]);
      })
      .map(([label, items]) => ({ label, items }));
  }

  function renderEmptyState(el, message, opts = {}) {
    el.innerHTML = `
      <div class="card text-center py-16">
        <span class="material-icons text-rewst-gray" style="font-size:40px;">inbox</span>
        <p class="text-rewst-gray mt-3">${esc(message)}</p>
      </div>
    `;

    if (opts.rawOutput !== undefined) {
      const card = el.querySelector('.card');
      const details = document.createElement('details');
      details.className = 'text-xs mt-4 text-left max-w-2xl mx-auto';
      const summary = document.createElement('summary');
      summary.className = 'cursor-pointer text-rewst-teal hover:underline text-center';
      summary.textContent = 'Show raw output';
      details.appendChild(summary);
      const pre = document.createElement('pre');
      pre.className = 'whitespace-pre-wrap text-xs mt-2 p-2 rounded border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900 text-gray-800 dark:text-gray-200 max-h-72 overflow-auto select-all';
      let rawText;
      try {
        rawText = JSON.stringify(opts.rawOutput, null, 2);
      } catch (e) {
        rawText = String(opts.rawOutput);
      }
      pre.textContent = rawText || '(nothing captured — this workflow may not have run yet this session)';
      details.appendChild(pre);
      card.appendChild(details);
    }
  }

  function renderErrorState(reason) {
    const metricsEl = document.getElementById('am-metrics');
    const bodyEl = document.getElementById('am-body');
    if (metricsEl) metricsEl.innerHTML = '';
    if (!bodyEl) return;
    const msg = (reason && reason.message) ? reason.message : 'Unknown error';
    bodyEl.innerHTML = `
      <div class="card text-center py-16" style="border: 2px solid var(--rewst-error);">
        <span class="material-icons" style="font-size:40px;color:var(--rewst-error);">error_outline</span>
        <p class="font-semibold mt-3">Failed to load assets</p>
        <p class="text-rewst-gray text-sm mt-1 max-w-md mx-auto">${esc(msg)}</p>
        <button id="am-retry-btn" class="btn-secondary mt-4">Try Again</button>
      </div>
    `;
    const retryBtn = document.getElementById('am-retry-btn');
    if (retryBtn) retryBtn.addEventListener('click', () => loadAll());
  }

  // ─────────────────────────────────────────────────────────
  //  FILTER DRAWER
  // ─────────────────────────────────────────────────────────
  function _filterField(label, values, selectedSet, onChange) {
    const field = document.createElement('div');
    field.className = 'flex flex-col gap-1';
    const lbl = document.createElement('label');
    lbl.className = 'text-sm font-medium text-rewst-dark-gray';
    lbl.textContent = label;
    field.appendChild(lbl);
    const options = values.map(v => ({ value: v, label: v }));
    const ms = RewstDOM.createMultiSelect(options, {
      placeholder: `Any ${label.toLowerCase()}`,
      defaultValues: [...selectedSet],
      onChange,
    });
    field.appendChild(ms);
    return field;
  }

  function openFiltersDrawer() {
    document.getElementById('drawer-title').textContent = 'Filters';
    const body = document.getElementById('drawer-body');
    body.innerHTML = '';

    const statusNames = AssetState.sortedStatuses.map(s => s.name).filter(Boolean);
    const typeNames = [...new Set(AssetState.assets.map(a => a.assettype_name).filter(Boolean))].sort();
    const siteNames = [...new Set(AssetState.assets.map(a => a.site_name).filter(Boolean))].sort();
    const clientNames = [...new Set(AssetState.assets.map(a => a.client_name).filter(Boolean))].sort();
    // 'Unassigned' pinned first, then every distinct assignee name that
    // actually appears on an asset today — lets a tech pick "show me
    // everything on Jane's desk" just as easily as "show me unassigned".
    // Leaving this filter empty (the default) shows assets regardless of
    // who — or whether anyone — they're assigned to.
    const assignedToNames = ['Unassigned', ...[...new Set(AssetState.assets.map(a => a.username).filter(Boolean))].sort()];
    const warrantyOptions = ['In Warranty', 'Expiring Soon', 'Expired', 'No Warranty Data'];
    const dataQualityOptions = ['Missing Site', 'Missing Type', 'Unresolved Status'];

    const wrap = document.createElement('div');
    wrap.className = 'flex flex-col gap-5';

    wrap.appendChild(_filterField('Status', statusNames, AssetState.filters.status, (vals) => {
      AssetState.filters.status = new Set(vals);
      renderBody();
    }));
    wrap.appendChild(_filterField('Type', typeNames, AssetState.filters.type, (vals) => {
      AssetState.filters.type = new Set(vals);
      renderBody();
    }));
    wrap.appendChild(_filterField('Site', siteNames, AssetState.filters.site, (vals) => {
      AssetState.filters.site = new Set(vals);
      renderBody();
    }));
    wrap.appendChild(_filterField('Client', clientNames, AssetState.filters.client, (vals) => {
      AssetState.filters.client = new Set(vals);
      renderBody();
    }));
    wrap.appendChild(_filterField('Assigned To', assignedToNames, AssetState.filters.assignedTo, (vals) => {
      AssetState.filters.assignedTo = new Set(vals);
      renderBody();
    }));
    wrap.appendChild(_filterField('Warranty', warrantyOptions, AssetState.filters.warranty, (vals) => {
      AssetState.filters.warranty = new Set(vals);
      renderBody();
    }));
    wrap.appendChild(_filterField('Data Quality', dataQualityOptions, AssetState.filters.dataQuality, (vals) => {
      AssetState.filters.dataQuality = new Set(vals);
      renderBody();
    }));

    const clearBtn = document.createElement('button');
    clearBtn.className = 'btn-tertiary w-full justify-center flex items-center gap-2 mt-2';
    clearBtn.innerHTML = '<span class="material-icons">clear_all</span> Clear all filters';
    clearBtn.addEventListener('click', () => {
      AssetState.filters = { status: new Set(), type: new Set(), site: new Set(), client: new Set(), assignedTo: new Set(), warranty: new Set(), dataQuality: new Set() };
      renderBody();
      openFiltersDrawer(); // rebuild so the multiselect chips visually reset
    });
    wrap.appendChild(clearBtn);

    body.appendChild(wrap);
    window.openDrawer();
  }

  // ─────────────────────────────────────────────────────────
  //  ASSET DETAIL / EDIT DRAWER
  // ─────────────────────────────────────────────────────────
  function _roRow(label, value) {
    const display = (value === null || value === undefined || value === '') ? '—' : esc(value);
    return `<dt class="text-rewst-gray col-span-1">${esc(label)}</dt><dd class="col-span-2 font-medium text-rewst-black dark:text-white">${display}</dd>`;
  }

  function _openAssetDrawer(asset) {
    document.getElementById('drawer-title').textContent = asset.inventory_number || 'Asset Details';
    const body = document.getElementById('drawer-body');
    body.innerHTML = '';

    const draft = { status_id: asset.status_id, notes: '', selectedUser: null };

    const matchedUser = asset.username
      ? AssetState.users.find(u => userDisplayName(u).trim().toLowerCase() === String(asset.username).trim().toLowerCase())
      : null;
    draft.selectedUser = matchedUser || null;

    const wrap = document.createElement('div');
    wrap.className = 'flex flex-col gap-5';

    // Read-only protected fields
    const roCard = document.createElement('div');
    roCard.className = 'rounded-md border border-gray-200 dark:border-gray-700 p-4 bg-gray-50 dark:bg-gray-900';
    roCard.innerHTML = `
      <div class="text-xs font-semibold uppercase tracking-wide text-rewst-gray mb-3">Asset Details (read-only)</div>
      <dl class="grid grid-cols-3 gap-y-2 text-sm">
        ${_roRow('Serial Number', asset.key_field)}
        ${_roRow('Model', asset.key_field2)}
        ${_roRow('Manufacturer', asset.key_field3)}
        ${_roRow('Asset Type', asset.assettype_name)}
        ${_roRow('Site', asset.site_name)}
        ${_roRow('Current Assignment', asset.username || 'Unassigned')}
        ${_roRow('Warranty Start', fmtDate(asset.warranty_start))}
        ${_roRow('Warranty End', fmtDate(asset.warranty_end))}
      </dl>
    `;
    wrap.appendChild(roCard);

    // Editable: Status
    const statusField = document.createElement('div');
    statusField.className = 'flex flex-col gap-1';
    statusField.innerHTML = '<label class="text-sm font-medium text-rewst-dark-gray">Status</label>';
    // Build options AND the pre-selected value from the same _statusValueFor
    // key space (lookupid when present, else id) — using s.id directly here
    // while asset.status_id is actually a lookupid is what left the
    // dropdown stuck on the "Select status" placeholder even for assets
    // with a perfectly valid, known status.
    const statusOptions = AssetState.sortedStatuses.map(s => ({ value: _statusValueFor(s), label: s.name }));
    const currentStatus = AssetState.statusById[asset.status_id];
    const statusDefaultValue = currentStatus ? _statusValueFor(currentStatus) : String(asset.status_id);
    const statusDropdown = RewstDOM.createStyledDropdown(statusOptions, {
      defaultValue: statusDefaultValue,
      placeholder: 'Select status',
      // val is now in the same lookupid-preferring space asset.status_id
      // comes in as, so round-tripping it straight back to draft.status_id
      // keeps the save payload consistent with what Halo gave us.
      onChange: (opt, val) => { draft.status_id = Number(val); updateAssignmentState(); },
    });
    statusField.appendChild(statusDropdown);

    // Same on-page diagnostic as Assigned User below — if no statuses ever
    // loaded this session, the dropdown will always be empty regardless of
    // the value-matching fix above, and that's worth distinguishing from
    // "the workflow just hasn't run yet."
    if (AssetState.statuses.length === 0) {
      const statusCountLine = document.createElement('p');
      statusCountLine.className = 'text-xs mt-1';
      statusCountLine.style.color = 'var(--rewst-error, #C0392B)';
      statusCountLine.textContent = 'No statuses loaded from Get Asset Statuses — the dropdown has nothing to select.';
      statusField.appendChild(statusCountLine);

      const rawDetails = document.createElement('details');
      rawDetails.className = 'text-xs mt-1';
      const rawSummary = document.createElement('summary');
      rawSummary.className = 'cursor-pointer text-rewst-teal hover:underline';
      rawSummary.textContent = 'Show raw output';
      rawDetails.appendChild(rawSummary);
      const rawPre = document.createElement('pre');
      rawPre.className = 'whitespace-pre-wrap text-xs mt-1 p-2 rounded border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900 text-gray-800 dark:text-gray-200 max-h-56 overflow-auto select-all';
      let rawText;
      try {
        rawText = JSON.stringify(AssetState.lastStatusesRawOutput, null, 2);
      } catch (e) {
        rawText = String(AssetState.lastStatusesRawOutput);
      }
      rawPre.textContent = rawText || '(nothing captured — Get Asset Statuses may not have run yet this session)';
      rawDetails.appendChild(rawPre);
      statusField.appendChild(rawDetails);
    }

    wrap.appendChild(statusField);

    // Editable: Assigned user
    const assignField = document.createElement('div');
    assignField.className = 'flex flex-col gap-1';
    assignField.innerHTML = '<label class="text-sm font-medium text-rewst-dark-gray">Assigned User</label>';
    const assignInner = document.createElement('div');
    assignInner.id = 'am-assign-wrap';
    assignInner.className = 'flex flex-col gap-2';

    // Always-visible diagnostic — no DevTools/console needed to see whether
    // Get Client Users actually populated AssetState.users in this session.
    const userCountLine = document.createElement('p');
    userCountLine.className = 'text-xs text-rewst-gray';
    userCountLine.textContent = `(${AssetState.users.length} user record${AssetState.users.length === 1 ? '' : 's'} loaded from Get Client Users)`;
    assignInner.appendChild(userCountLine);

    if (AssetState.usersFromOptionsFallback) {
      const fallbackNote = document.createElement('p');
      fallbackNote.className = 'text-xs';
      fallbackNote.style.color = 'var(--rewst-orange, #B07000)';
      fallbackNote.textContent = 'Using a simplified name-only list (the workflow\'s output doesn\'t include full user records) — assignment will fall back to this asset\'s own site/client info.';
      assignInner.appendChild(fallbackNote);
    }

    // Raw output dump, directly on-page and selectable — sidesteps every
    // DevTools console/iframe-frame issue entirely. Only rendered when it's
    // actually useful (i.e. something looks off) to avoid cluttering the
    // drawer once this is working reliably.
    if (AssetState.users.length === 0 || !AssetState.users.some(u => u && u.name)) {
      const rawDetails = document.createElement('details');
      rawDetails.className = 'text-xs';
      const rawSummary = document.createElement('summary');
      rawSummary.className = 'cursor-pointer text-rewst-teal hover:underline';
      rawSummary.textContent = 'Show raw Get Client Users output';
      rawDetails.appendChild(rawSummary);
      const rawPre = document.createElement('pre');
      rawPre.className = 'whitespace-pre-wrap text-xs mt-1 p-2 rounded border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900 text-gray-800 dark:text-gray-200 max-h-56 overflow-auto select-all';
      let rawText;
      try {
        rawText = JSON.stringify(AssetState.lastUsersRawOutput, null, 2);
      } catch (e) {
        rawText = String(AssetState.lastUsersRawOutput);
      }
      rawPre.textContent = rawText || '(nothing captured — Get Client Users may not have run yet this session)';
      rawDetails.appendChild(rawPre);
      assignInner.appendChild(rawDetails);
    }

    const visibleUsers = AssetState.users.filter(u => !isUserInactive(u) || (matchedUser && u.id === matchedUser.id));
    const hasSite = visibleUsers.some(u => u.site_name);
    // Get Client Users has been observed returning either a full Halo contact
    // record (emailaddress) or a simplified shape (email) — detect whichever
    // field is actually present rather than assuming one name.
    const emailField = visibleUsers.some(u => u.emailaddress) ? 'emailaddress' : (visibleUsers.some(u => u.email) ? 'email' : null);
    // createAutocomplete reads item[labelKey] directly — it doesn't know about
    // userDisplayName()'s firstname+surname/email fallback. Guarantee a `name`
    // on every item we hand it so rows never render blank when the workflow's
    // user records don't have a populated `name` field.
    const autocompleteUsers = visibleUsers.map(u => ({ ...u, name: u.name || userDisplayName(u) }));
    const userAutocomplete = RewstDOM.createAutocomplete(autocompleteUsers, {
      labelKey: 'name',
      valueKey: 'id',
      subtitleKey: hasSite ? 'site_name' : emailField,
      placeholder: 'Search users...',
      onSelect: (item) => { draft.selectedUser = item; },
      showClearButton: true,
    });
    assignInner.appendChild(userAutocomplete);

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'text-xs text-rewst-teal hover:underline self-start';
    clearBtn.textContent = 'Unassign (send to inventory)';
    clearBtn.addEventListener('click', () => {
      draft.selectedUser = null;
      if (typeof userAutocomplete.clear === 'function') userAutocomplete.clear();
    });
    assignInner.appendChild(clearBtn);

    const hint = document.createElement('p');
    hint.id = 'am-assign-hint';
    hint.className = 'text-xs text-rewst-gray hidden';
    assignInner.appendChild(hint);

    if (matchedUser) {
      if (typeof userAutocomplete.setValue === 'function') userAutocomplete.setValue(matchedUser.id);
    } else if (asset.username) {
      const unmatchedHint = document.createElement('p');
      unmatchedHint.className = 'text-xs text-rewst-gray italic';
      unmatchedHint.textContent = `Currently shown in Halo as "${asset.username}" — no matching user record found. Select a user below to reassign, or leave as-is.`;
      assignInner.appendChild(unmatchedHint);
    }

    assignField.appendChild(assignInner);
    wrap.appendChild(assignField);

    function updateAssignmentState() {
      const status = AssetState.statusById[draft.status_id];
      const name = status ? status.name : '';
      const clears = isClientStockOrEnRoute(name);
      if (clears) {
        draft.selectedUser = null;
        if (typeof userAutocomplete.clear === 'function') userAutocomplete.clear();
        assignInner.classList.add('opacity-50', 'pointer-events-none');
        hint.textContent = 'This status automatically clears assignment (Client Stock / En-Route) — asset will be sent as unassigned.';
        hint.classList.remove('hidden');
      } else {
        assignInner.classList.remove('opacity-50', 'pointer-events-none');
        if (isActiveStatus(name)) {
          hint.textContent = 'Active status requires an assigned user.';
          hint.classList.remove('hidden');
        } else {
          hint.textContent = '';
          hint.classList.add('hidden');
        }
      }
    }
    updateAssignmentState();

    // Editable: Notes
    const notesField = document.createElement('div');
    notesField.className = 'flex flex-col gap-1';
    notesField.innerHTML = `
      <label class="text-sm font-medium text-rewst-dark-gray">Notes</label>
      <textarea id="am-notes" rows="3" class="border-2 border-rewst-light-gray rounded-md px-3 py-2 text-sm dark:bg-gray-800 dark:border-gray-600 dark:text-white focus:outline-none focus:border-rewst-teal transition-colors" placeholder="Add notes for this update..."></textarea>
      <p class="text-xs text-rewst-gray italic">Notes are sent with this update — Halo doesn't return previous notes, so this field always starts blank.</p>
    `;
    wrap.appendChild(notesField);
    notesField.querySelector('#am-notes').addEventListener('input', (e) => { draft.notes = e.target.value; });

    // Actions
    const actions = document.createElement('div');
    actions.className = 'flex flex-col gap-2 pt-4 mt-2 border-t border-gray-200 dark:border-gray-700';

    const saveBtn = document.createElement('button');
    saveBtn.id = 'am-save-btn';
    saveBtn.className = 'btn-primary w-full justify-center flex items-center gap-2';
    saveBtn.innerHTML = '<span class="material-icons">save</span> Save Changes';
    saveBtn.addEventListener('click', () => _handleSaveAsset(asset, draft, saveBtn));
    actions.appendChild(saveBtn);

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'btn-secondary w-full justify-center flex items-center gap-2';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', () => window.closeDrawer());
    actions.appendChild(cancelBtn);

    wrap.appendChild(actions);
    body.appendChild(wrap);
    window.openDrawer();
  }

  async function _handleSaveAsset(asset, draft, saveBtn) {
    const status = AssetState.statusById[draft.status_id];
    const statusName = status ? status.name : '';
    const clears = isClientStockOrEnRoute(statusName);
    const usersPayload = clears ? [] : (draft.selectedUser ? [cleanUserForHalo(draft.selectedUser, asset)] : []);

    if (!clears && isActiveStatus(statusName) && usersPayload.length === 0) {
      RewstDOM.showWarning('Active status requires an assigned user — select a user or choose a different status.');
      return;
    }

    const payload = {
      asset_id: asset.id,
      changeguid: asset.changeguid,
      site_id: asset.site_id,
      inventory_number: asset.inventory_number,
      status_id: draft.status_id,
      notes: draft.notes || '',
      users: usersPayload,
    };

    const originalHtml = saveBtn.innerHTML;
    saveBtn.disabled = true;
    saveBtn.innerHTML = '<span class="material-icons" style="animation:am-spin 0.7s linear infinite;">refresh</span> Saving…';

    try {
      const orgId = AssetState.selectedOrg && AssetState.selectedOrg.id;
      await runWorkflowForOrg(WORKFLOW_IDS.UPDATE_ASSET, orgId, payload);
      RewstDOM.showSuccess(`${asset.inventory_number || 'Asset'} updated`);
      window.closeDrawer();
      await refreshAssetsOnly();
    } catch (err) {
      console.error('[AssetManager] Update Asset failed:', err);
      RewstDOM.showError(`Update failed: ${err.message || 'Unknown error'}`);
      saveBtn.disabled = false;
      saveBtn.innerHTML = originalHtml;
    }
  }

  // ─────────────────────────────────────────────────────────
  //  TOOLBAR + SHELL
  // ─────────────────────────────────────────────────────────
  function renderShell() {
    container.innerHTML = '';

    const metrics = document.createElement('div');
    metrics.id = 'am-metrics';
    metrics.className = 'grid grid-cols-2 md:grid-cols-5 gap-4 mb-6';
    container.appendChild(metrics);

    const toolbar = document.createElement('div');
    toolbar.id = 'am-toolbar';
    toolbar.className = 'flex flex-wrap items-center gap-3 mb-4';
    container.appendChild(toolbar);

    const body = document.createElement('div');
    body.id = 'am-body';
    container.appendChild(body);

    const searchWrap = document.createElement('div');
    searchWrap.className = 'relative flex-1 min-w-[220px] max-w-sm';
    searchWrap.innerHTML = `<span class="material-icons absolute left-3 top-1/2 -translate-y-1/2 text-rewst-gray" style="font-size:20px;">search</span><input id="am-search" type="text" placeholder="Search assets..." class="w-full pl-10 pr-3 py-2 border-2 border-rewst-light-gray rounded-md text-sm dark:bg-gray-800 dark:border-gray-600 dark:text-white focus:outline-none focus:border-rewst-teal transition-colors">`;
    toolbar.appendChild(searchWrap);

    const groupWrap = document.createElement('div');
    groupWrap.className = 'flex items-center gap-2';
    const groupLabel = document.createElement('span');
    groupLabel.className = 'text-sm text-rewst-gray whitespace-nowrap';
    groupLabel.textContent = 'Group by:';
    groupWrap.appendChild(groupLabel);
    const groupDropdown = RewstDOM.createStyledDropdown(
      [{ value: 'none', label: 'None' }, { value: 'status', label: 'Status' }, { value: 'type', label: 'Type' }, { value: 'site', label: 'Site' }],
      {
        defaultValue: AssetState.groupBy,
        placeholder: 'None',
        onChange: (opt, val) => { AssetState.groupBy = val; renderBody(); },
      }
    );
    groupWrap.appendChild(groupDropdown);
    toolbar.appendChild(groupWrap);

    let searchTimer = null;
    document.getElementById('am-search').addEventListener('input', (e) => {
      clearTimeout(searchTimer);
      const val = e.target.value;
      searchTimer = setTimeout(() => { AssetState.search = val.trim().toLowerCase(); renderBody(); }, 150);
    });
  }

  // ─────────────────────────────────────────────────────────
  //  DATA — LOAD (parallel) + REFRESH
  // ─────────────────────────────────────────────────────────
  function buildStatusIndex() {
    AssetState.statusById = {};
    AssetState.statuses.forEach(s => {
      if (s.id != null) AssetState.statusById[s.id] = s;
      if (s.lookupid != null && AssetState.statusById[s.lookupid] === undefined) AssetState.statusById[s.lookupid] = s;
    });
    AssetState.sortedStatuses = [...AssetState.statuses].sort((a, b) => (Number(a.sequence) || 0) - (Number(b.sequence) || 0));
    AssetState.statusSortKeys = {};
    AssetState.sortedStatuses.forEach((s, i) => { AssetState.statusSortKeys[s.name] = i + 1; });
  }

  async function loadAll() {
    if (AssetState.isLoading || !AssetState.selectedOrg) return;
    AssetState.isLoading = true;

    const metricsEl = document.getElementById('am-metrics');
    const bodyEl = document.getElementById('am-body');
    if (metricsEl) {
      metricsEl.innerHTML = '';
      for (let i = 0; i < 5; i++) {
        const d = document.createElement('div');
        metricsEl.appendChild(d);
        RewstDOM.showMetricSkeleton(d);
      }
    }
    if (bodyEl) {
      bodyEl.innerHTML = '';
      const skelWrap = document.createElement('div');
      skelWrap.className = 'card p-0 overflow-hidden am-table-wrap';
      bodyEl.appendChild(skelWrap);
      RewstDOM.showTableSkeleton(skelWrap, 8);
    }

    const orgId = AssetState.selectedOrg && AssetState.selectedOrg.id;
    const [statusesRes, assetsRes, usersRes] = await Promise.allSettled([
      runWorkflowForOrgRetryingEmpty(WORKFLOW_IDS.GET_ASSET_STATUSES, orgId,
        (v) => extractArray(v, PREFERRED_KEYS.statuses).length === 0),
      runWorkflowForOrgRetryingEmpty(WORKFLOW_IDS.GET_CLIENT_ASSETS, orgId,
        (v) => extractArray(v, PREFERRED_KEYS.assets).length === 0),
      runWorkflowForOrgRetryingEmpty(WORKFLOW_IDS.GET_CLIENT_USERS, orgId, (v) => {
        if (extractArray(v, PREFERRED_KEYS.users).length > 0) return false;
        const rawOut = (v && v.output !== undefined) ? v.output : v;
        return usersFromOptionsFallback(rawOut).length === 0; // still empty even with the options fallback
      }),
    ]);

    if (statusesRes.status === 'fulfilled') {
      AssetState.statuses = extractArray(statusesRes.value, PREFERRED_KEYS.statuses);
      // Same on-page diagnostic pattern as Get Client Assets/Users — capture
      // the raw output so "ran successfully but extractArray() found
      // nothing" is visible directly on-page (see the Status field in the
      // asset detail drawer) instead of looking identical to "this customer
      // genuinely has zero statuses," which never happens in practice.
      AssetState.lastStatusesRawOutput = (statusesRes.value && statusesRes.value.output !== undefined) ? statusesRes.value.output : statusesRes.value;
      if (AssetState.statuses.length === 0) {
        RewstDOM.showWarning('Get Asset Statuses ran successfully but returned no recognizable status records — open any asset and expand "Show raw output" under Status to see exactly what came back.', 9000);
      }
      console.log('[AssetManager] Get Asset Statuses raw output:', AssetState.lastStatusesRawOutput);
      console.log('[AssetManager] Get Asset Statuses extracted', AssetState.statuses.length, 'status(es). First record:', AssetState.statuses[0]);
    } else {
      console.error('[AssetManager] Get Asset Statuses failed:', statusesRes.reason);
      RewstDOM.showWarning('Could not load asset statuses — status names/filters may be limited.', 6000);
      AssetState.statuses = [];
      AssetState.lastStatusesRawOutput = { error: String((statusesRes.reason && statusesRes.reason.message) || statusesRes.reason) };
    }
    buildStatusIndex();

    if (assetsRes.status === 'fulfilled') {
      AssetState.assets = extractArray(assetsRes.value, PREFERRED_KEYS.assets).map(normalizeAsset);
      // Same on-page diagnostic pattern as Get Client Users below — a
      // workflow that "ran successfully" per Rewst but handed back a shape
      // extractArray() doesn't recognize looks identical to "zero assets"
      // from here, so capture the raw output and surface it directly
      // rather than assuming the customer genuinely has no assets.
      AssetState.lastAssetsRawOutput = (assetsRes.value && assetsRes.value.output !== undefined) ? assetsRes.value.output : assetsRes.value;
      if (AssetState.assets.length === 0) {
        RewstDOM.showWarning('Get Client Assets ran successfully but returned no recognizable asset records — expand "Show raw output" below the empty state to see exactly what came back.', 9000);
      }
      console.log('[AssetManager] Get Client Assets raw output:', AssetState.lastAssetsRawOutput);
      console.log('[AssetManager] Get Client Assets extracted', AssetState.assets.length, 'asset(s). First record:', AssetState.assets[0]);
    } else {
      console.error('[AssetManager] Get Client Assets failed:', assetsRes.reason);
      AssetState.assets = [];
      AssetState.lastAssetsRawOutput = { error: String((assetsRes.reason && assetsRes.reason.message) || assetsRes.reason) };
      AssetState.isLoading = false;
      renderErrorState(assetsRes.reason);
      return;
    }

    if (usersRes.status === 'fulfilled') {
      AssetState.users = extractArray(usersRes.value, PREFERRED_KEYS.users);
      // Store the raw output so it can be dumped directly on-page (see the
      // Assigned User field in the detail drawer) — DevTools console frame
      // context has proven unreliable to get to, so this is now the primary
      // way to inspect exactly what the workflow handed us.
      AssetState.lastUsersRawOutput = (usersRes.value && usersRes.value.output !== undefined) ? usersRes.value.output : usersRes.value;
      AssetState.usersFromOptionsFallback = false;

      if (AssetState.users.length === 0) {
        const fallbackUsers = usersFromOptionsFallback(AssetState.lastUsersRawOutput);
        if (fallbackUsers.length > 0) {
          AssetState.users = fallbackUsers;
          AssetState.usersFromOptionsFallback = true;
          RewstDOM.showWarning('Get Client Users\' output only includes a simplified name/ID list ("options") — using that as a fallback. For fully accurate assignment (site, client, etc.), ask whoever manages that workflow to add the full user record to its declared Output.', 10000);
        } else {
          RewstDOM.showWarning('Get Client Users ran successfully but returned no recognizable user records — open any asset and expand "Show raw output" under Assigned User to see exactly what came back.', 9000);
        }
      }

      console.log('[AssetManager] Get Client Users raw output:', AssetState.lastUsersRawOutput);
      console.log('[AssetManager] Get Client Users extracted', AssetState.users.length, 'user(s). First record:', AssetState.users[0], 'usedOptionsFallback:', AssetState.usersFromOptionsFallback);
    } else {
      console.error('[AssetManager] Get Client Users failed:', usersRes.reason);
      RewstDOM.showWarning('Could not load client users — assignment editing will be limited.', 6000);
      AssetState.users = [];
      AssetState.lastUsersRawOutput = { error: String((usersRes.reason && usersRes.reason.message) || usersRes.reason) };
    }

    console.log('[AssetManager] loaded:', {
      statuses: AssetState.statuses.length,
      assets: AssetState.assets.length,
      users: AssetState.users.length,
    });

    AssetState.isLoading = false;
    renderMetrics();
    renderBody();
    updateHeaderDiagnostics();
  }

  // Plain on-page text — visible the instant the app loads, no DevTools or
  // console frame-hunting required to see whether each data source actually
  // came back populated.
  function updateHeaderDiagnostics() {
    const el = document.querySelector('#sticky-header .header-subtitle');
    if (!el) return;
    if (!AssetState.selectedOrg) {
      el.textContent = 'HaloPSA asset inventory, assignment, and status tracking';
      return;
    }
    el.textContent = `${AssetState.selectedOrg.name} — loaded ${AssetState.assets.length} assets, ${AssetState.statuses.length} statuses, ${AssetState.users.length} users`;
  }

  // ─────────────────────────────────────────────────────────
  //  CUSTOMER PICKER — this app is one shared top-level tool used
  //  across every managed customer, so nothing Halo-related loads
  //  until a Acme employee picks a single customer (a Rewst
  //  org). Everything after that point is scoped to the chosen org
  //  via runWorkflowForOrg() rather than the ambient logged-in org.
  // ─────────────────────────────────────────────────────────
  async function renderCustomerPicker() {
    container.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'max-w-md mx-auto mt-16';
    wrap.innerHTML = `
      <div class="card text-center py-10 px-8">
        <span class="material-icons text-rewst-teal" style="font-size:40px;">business</span>
        <h2 class="text-lg font-semibold text-rewst-black dark:text-white mt-3 mb-1">Select a Customer</h2>
        <p class="text-sm text-rewst-gray mb-6">Choose which customer's HaloPSA assets you want to manage.</p>
        <div id="am-customer-picker-slot" class="text-left"></div>
      </div>
    `;
    container.appendChild(wrap);

    const slot = document.getElementById('am-customer-picker-slot');
    slot.innerHTML = '<p class="text-sm text-rewst-gray text-center">Loading customers&hellip;</p>';

    try {
      const orgs = await rewst.getManagedOrganizations();
      AssetState.customers = (orgs || [])
        .filter(o => o.isEnabled !== false)
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));

      if (AssetState.customers.length === 0) {
        slot.innerHTML = '<p class="text-sm text-center" style="color:var(--rewst-error);">No managed customers found for this organization.</p>';
        return;
      }

      slot.innerHTML = '';
      const picker = RewstDOM.createAutocomplete(AssetState.customers, {
        labelKey: 'name',
        valueKey: 'id',
        placeholder: 'Search customers...',
        onSelect: (org) => { selectCustomer(org); },
        showClearButton: false,
      });
      slot.appendChild(picker);
    } catch (err) {
      console.error('[AssetManager] Failed to load managed organizations:', err);
      slot.innerHTML = `<p class="text-sm text-center" style="color:var(--rewst-error);">Failed to load customer list: ${esc(err.message || 'Unknown error')}</p>`;
    }
  }

  async function selectCustomer(org) {
    AssetState.selectedOrg = org;

    // Reset all customer-specific state so nothing from a previously
    // viewed customer (search text, filters, cached rows) carries over.
    AssetState.statuses = [];
    AssetState.statusById = {};
    AssetState.sortedStatuses = [];
    AssetState.statusSortKeys = {};
    AssetState.assets = [];
    AssetState.users = [];
    AssetState.search = '';
    AssetState.groupBy = 'none';
    AssetState.filters = { status: new Set(), type: new Set(), site: new Set(), client: new Set(), assignedTo: new Set(), warranty: new Set(), dataQuality: new Set() };
    AssetState.usersFromOptionsFallback = false;
    AssetState.lastUsersRawOutput = null;

    renderShell();

    const refreshBtn = document.getElementById('am-refresh-btn');
    const filterBtn = document.getElementById('open-filter-drawer');
    const switchBtn = document.getElementById('am-switch-customer-btn');
    if (refreshBtn) refreshBtn.classList.remove('hidden');
    if (filterBtn) filterBtn.classList.remove('hidden');
    if (switchBtn) switchBtn.classList.remove('hidden');

    updateHeaderDiagnostics();
    await loadAll();
  }

  async function refreshAssetsOnly() {
    try {
      const orgId = AssetState.selectedOrg && AssetState.selectedOrg.id;
      const result = await runWorkflowForOrg(WORKFLOW_IDS.GET_CLIENT_ASSETS, orgId);
      AssetState.assets = extractArray(result, PREFERRED_KEYS.assets).map(normalizeAsset);
      renderMetrics();
      renderBody();
    } catch (err) {
      console.error('[AssetManager] refreshAssetsOnly failed:', err);
      RewstDOM.showError('Asset saved, but refreshing the list failed — reload to see the latest data.');
    }
  }

  // ─────────────────────────────────────────────────────────
  //  BOOT — customer picker gates the dashboard (see CUSTOMER
  //  PICKER section above). Refresh/Filters/Switch Customer live
  //  in the static header (outside `container`), so their
  //  listeners are bound once here and just toggled visible/
  //  hidden as the picker/dashboard views switch.
  // ─────────────────────────────────────────────────────────
  const refreshBtn = document.getElementById('am-refresh-btn');
  const filterBtn = document.getElementById('open-filter-drawer');
  const switchBtn = document.getElementById('am-switch-customer-btn');

  if (refreshBtn) refreshBtn.classList.add('hidden');
  if (filterBtn) filterBtn.classList.add('hidden');

  if (refreshBtn) refreshBtn.addEventListener('click', () => { if (!AssetState.isLoading && AssetState.selectedOrg) loadAll(); });
  if (filterBtn) filterBtn.addEventListener('click', openFiltersDrawer);
  if (switchBtn) {
    switchBtn.addEventListener('click', () => {
      AssetState.selectedOrg = null;
      if (refreshBtn) refreshBtn.classList.add('hidden');
      if (filterBtn) filterBtn.classList.add('hidden');
      switchBtn.classList.add('hidden');
      updateHeaderDiagnostics();
      renderCustomerPicker();
    });
  }

  await renderCustomerPicker();
});
