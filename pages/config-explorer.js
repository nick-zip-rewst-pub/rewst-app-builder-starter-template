// ============================================================
// Acme CONFIG EXPLORER
//
// Internal lookup tool for Acme Technology Solutions techs: pick a
// ConnectWise company, then view all of that company's ConnectWise
// configurations in a searchable/filterable table.
//
// Data flow:
//   loadCompanies()        → runs COMPANIES_WORKFLOW_ID once on page
//                             load (no input), populates the company
//                             autocomplete from result.output.options
//   loadConfigs(companyId) → runs CONFIGS_WORKFLOW_ID with
//                             { company_id: companyId }, renders the
//                             metric strip + table from
//                             result.output.configs
//
// Workflow IDs:
//   COMPANIES_WORKFLOW_ID — lists ConnectWise companies for this org
//   CONFIGS_WORKFLOW_ID   — lists ConnectWise configs for a given company_id
//
// Confirmed workflow output shapes (verified against live console output,
// not guessed — see project notes/chat history for the full samples):
//   Companies: { options: [{ label: 'Company Name', value: 3443 }] }
//              — dropdown-option shape. `value` is the ConnectWise company id
//              used as the `company_id` input to CONFIGS_WORKFLOW_ID.
//   Configs:   { configs: [{ label: 'Config Name', value: 49431 }] }
//              — same flattened dropdown-option shape as companies (verified
//              twice via console). ConnectWise has richer per-config data
//              (type, status, company, _info dates) and it's visible inside
//              the workflow, but the workflow's current output step only
//              passes through label/value pairs, not the full objects.
//              normalizeConfig() below opportunistically reads the richer
//              fields (c.type?.name, c._info?.lastUpdated, etc.) so the
//              table/metrics upgrade automatically once the workflow's
//              output step is changed to return full config objects —
//              no app code changes needed at that point.
// ============================================================

registerPage('config-explorer', async function(container) {

  // ─────────────────────────────────────────────────────────
  //  WORKFLOW IDs
  // ─────────────────────────────────────────────────────────
  const COMPANIES_WORKFLOW_ID = '00000000-0000-0000-0000-000000000017';
  const CONFIGS_WORKFLOW_ID   = '00000000-0000-0000-0000-000000000018';

  // TODO: these two workflows don't exist yet — deactivate/delete UI is
  // wired up and ready, but shows a "not wired up yet" toast until real
  // workflow IDs are dropped in here. Each will be run with
  // { config_id, company_id } as input once built.
  const DEACTIVATE_CONFIG_WORKFLOW_ID = null;
  const DELETE_CONFIG_WORKFLOW_ID     = null;

  // Config type name → badge color. Types not listed here fall back to
  // gray rather than erroring — ConnectWise type lists vary per org and
  // grow over time, so this list doesn't need to be exhaustive.
  const TYPE_BADGE_COLORS = {
    'Compass - Firewall': 'error',
    'Compass - Critical Passwords': 'error',
    'Compass - Switch': 'teal',
    'Compass - WiFi': 'teal',
    'Compass - Wireless AP': 'teal',
    'Compass - Wireless Standalone': 'teal',
    'Managed Workstation': 'teal',
    'Compass - Server (Physical)': 'fandango',
    'Compass - Hypervisor / Virtualization': 'fandango',
    'Compass - External Storage': 'fandango',
    '3rd Party Software Information': 'fandango',
    'Compass - UPS': 'warning',
    'Compass - Backup System': 'warning',
    'Compass - Internet Provider': 'success',
    'Compass - Domain Registrar': 'success',
    'Maintenance': 'orange',
    'Documents': 'gray',
    'Compass - Printer': 'gray',
    'Compass - Audit Requirement Questions': 'gray',
  };

  // ─────────────────────────────────────────────────────────
  //  STATE
  // ─────────────────────────────────────────────────────────
  let companies = [];
  let selectedCompany = null;
  let currentConfigs = []; // last normalized configs list, re-used when toggling views

  const ConfigExplorerState = {
    view: (() => {
      let stored = null;
      try { stored = localStorage.getItem('rewst-config-explorer-view'); } catch (e) {}
      return stored === 'grouped' ? 'grouped' : 'table';
    })(),
    groupBy: (() => {
      let stored = null;
      try { stored = localStorage.getItem('rewst-config-explorer-groupby'); } catch (e) {}
      return stored === 'status' ? 'status' : 'type';
    })(),
  };

  // ─────────────────────────────────────────────────────────
  //  UTILITIES
  // ─────────────────────────────────────────────────────────
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
    );
  }

  function fmtDate(iso) {
    if (!iso) return null;
    const d = new Date(iso);
    if (isNaN(d.getTime())) return null;
    return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function typeBadge(typeName) {
    // No fake "Unknown" badge — if the workflow doesn't return type data at
    // all, show a plain dash rather than implying we tried to classify it.
    if (!typeName) return '<span class="text-rewst-gray dark:text-gray-500 text-xs italic">&mdash;</span>';
    const color = TYPE_BADGE_COLORS[typeName] || 'gray';
    return `<span class="badge badge-${color}">${esc(typeName)}</span>`;
  }

  function statusBadge(statusName) {
    if (!statusName) return '<span class="text-rewst-gray dark:text-gray-500 text-xs italic">&mdash;</span>';
    const isActive = statusName.toLowerCase() === 'active';
    return `<span class="badge badge-${isActive ? 'success' : 'error'}">${esc(statusName)}</span>`;
  }

  // Normalize a config record regardless of whether the workflow returns
  // the flattened { label, value } dropdown-option shape (current reality)
  // or the full ConnectWise object shape ({ id, name, type: { name }, ... })
  // that the underlying API actually has available. Once the workflow's
  // output step is updated to pass through full objects, this function
  // picks up the richer fields automatically — no other code needs to change.
  function normalizeConfig(c) {
    return {
      id: c.id ?? c.value ?? null,
      name: c.name || c.label || '(unnamed)',
      type: c.type?.name || c.type_name || null,
      status: c.status?.name || c.status_name || null,
      lastUpdated: c._info?.lastUpdated || c.lastUpdated || null,
      updatedBy: c._info?.updatedBy || c.updatedBy || null,
      dateEntered: c._info?.dateEntered || c.dateEntered || null,
    };
  }

  function actionsCellHtml(row) {
    const idAttr = esc(String(row.id ?? ''));
    const nameAttr = esc(row.name || '');
    return `
      <div class="flex items-center gap-1">
        <button type="button" class="p-1.5 rounded hover:bg-rewst-light dark:hover:bg-gray-700 text-rewst-gray dark:text-gray-400 hover:text-orange-500 transition-colors" data-config-action="deactivate" data-config-id="${idAttr}" data-config-name="${nameAttr}" title="Deactivate configuration">
          <span class="material-icons" style="font-size:18px;">power_settings_new</span>
        </button>
        <button type="button" class="p-1.5 rounded hover:bg-rewst-light dark:hover:bg-gray-700 text-rewst-gray dark:text-gray-400 hover:text-rewst-error transition-colors" data-config-action="delete" data-config-id="${idAttr}" data-config-name="${nameAttr}" title="Delete configuration">
          <span class="material-icons" style="font-size:18px;">delete_outline</span>
        </button>
      </div>
    `;
  }

  // Delegated handler for both the table's Actions column and the grouped
  // view's card buttons — attach this same function as a click listener on
  // whatever container wraps the rendered rows/cards.
  function handleConfigActionClick(e) {
    const btn = e.target.closest('[data-config-action]');
    if (!btn) return;
    const action = btn.dataset.configAction;
    const configId = btn.dataset.configId;
    const configName = btn.dataset.configName;
    if (action === 'deactivate') handleDeactivateConfig(configId, configName);
    else if (action === 'delete') handleDeleteConfig(configId, configName);
  }

  async function handleDeactivateConfig(configId, configName) {
    if (!confirm(`Deactivate "${configName}"?\n\nThis will mark the ConnectWise configuration inactive.`)) return;

    if (!DEACTIVATE_CONFIG_WORKFLOW_ID) {
      RewstDOM.showWarning("Deactivation isn't wired up yet — waiting on a Rewst workflow for this action.", 5000);
      return;
    }

    try {
      await rewst.runWorkflowSmart(DEACTIVATE_CONFIG_WORKFLOW_ID, {
        config_id: configId,
        company_id: selectedCompany?.value,
      });
      RewstDOM.showSuccess(`Deactivated "${configName}"`);
      if (selectedCompany) loadConfigs(selectedCompany.value);
    } catch (err) {
      console.error('[ConfigExplorer] deactivateConfig failed:', err);
      RewstDOM.showError('Could not deactivate this configuration.');
    }
  }

  async function handleDeleteConfig(configId, configName) {
    if (!confirm(`Delete "${configName}"?\n\nThis permanently removes the ConnectWise configuration and cannot be undone.`)) return;

    if (!DELETE_CONFIG_WORKFLOW_ID) {
      RewstDOM.showWarning("Deletion isn't wired up yet — waiting on a Rewst workflow for this action.", 5000);
      return;
    }

    try {
      await rewst.runWorkflowSmart(DELETE_CONFIG_WORKFLOW_ID, {
        config_id: configId,
        company_id: selectedCompany?.value,
      });
      RewstDOM.showSuccess(`Deleted "${configName}"`);
      if (selectedCompany) loadConfigs(selectedCompany.value);
    } catch (err) {
      console.error('[ConfigExplorer] deleteConfig failed:', err);
      RewstDOM.showError('Could not delete this configuration.');
    }
  }

  function emptyPromptHtml() {
    return `
      <div class="card text-center py-12">
        <span class="material-icons text-4xl text-rewst-gray dark:text-gray-500 mb-2" style="opacity:0.5;">search</span>
        <p class="text-rewst-gray dark:text-gray-400">Select a customer above to view their configurations.</p>
      </div>
    `;
  }

  function errorPromptHtml(message) {
    return `
      <div class="card text-center py-12">
        <span class="material-icons text-4xl text-rewst-error mb-2">error_outline</span>
        <p class="text-rewst-error">${esc(message)}</p>
      </div>
    `;
  }

  // ─────────────────────────────────────────────────────────
  //  SHELL
  // ─────────────────────────────────────────────────────────
  container.innerHTML = `
    <div class="px-8 py-6 max-w-6xl mx-auto">
      <div class="mb-6">
        <h1 class="text-2xl font-semibold text-rewst-black dark:text-white">Config Explorer</h1>
        <p class="text-sm text-rewst-gray dark:text-gray-400 mt-1">
          Pick a customer to view their ConnectWise configurations.
        </p>
      </div>

      <div class="card mb-6" style="max-width: 480px;">
        <label class="block text-sm font-medium text-rewst-dark-gray dark:text-gray-300 mb-2">Customer</label>
        <div id="company-picker"></div>
        <p id="company-picker-status" class="text-xs text-rewst-gray dark:text-gray-400 mt-2">Loading customers&hellip;</p>
      </div>

      <div id="metric-strip" class="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6" style="display:none;"></div>

      <div id="configs-host">${emptyPromptHtml()}</div>
    </div>
  `;

  // ─────────────────────────────────────────────────────────
  //  DATA — LOAD COMPANIES
  // ─────────────────────────────────────────────────────────
  async function loadCompanies() {
    const statusEl = document.getElementById('company-picker-status');

    try {
      const result = await rewst.runWorkflowSmart(COMPANIES_WORKFLOW_ID);
      console.log('[ConfigExplorer] companies workflow raw result:', result);

      // Confirmed shape (via console inspection): result.output.options,
      // an array of { label, value } dropdown-option pairs. Other keys are
      // kept as fallbacks in case the workflow's shape changes later.
      let data = result?.output;
      let list = Array.isArray(data) ? data : (data?.options || data?.active_companies);
      if (!Array.isArray(list) && data && typeof data === 'object') {
        list = data.companies || data.results || data.rows || data.data
          || Object.values(data).find(v => Array.isArray(v));
      }

      if (!Array.isArray(list)) {
        console.error('[ConfigExplorer] Unrecognized companies output shape:', result);
        throw new Error('Workflow ran but returned no recognizable company list — check the console for the raw output shape.');
      }

      companies = list;
      statusEl.textContent = `${companies.length} customer${companies.length === 1 ? '' : 's'} loaded`;
      statusEl.className = 'text-xs text-rewst-gray dark:text-gray-400 mt-2';
      renderPicker();

    } catch (err) {
      console.error('[ConfigExplorer] loadCompanies failed:', err);
      statusEl.textContent = `Failed to load customers: ${err.message || 'unknown error'}`;
      statusEl.className = 'text-xs text-rewst-error mt-2';
      RewstDOM.showError('Could not load the customer list.');
    }
  }

  function renderPicker() {
    const host = document.getElementById('company-picker');
    host.innerHTML = '';

    const auto = RewstDOM.createAutocomplete(companies, {
      labelKey: 'label',
      valueKey: 'value',
      placeholder: 'Search customers…',
      showClearButton: true,
      onSelect: (item) => {
        selectedCompany = item || null;
        if (selectedCompany) {
          loadConfigs(selectedCompany.value);
        } else {
          currentConfigs = [];
          document.getElementById('metric-strip').style.display = 'none';
          document.getElementById('configs-host').innerHTML = emptyPromptHtml();
        }
      }
    });

    host.appendChild(auto);
  }

  // ─────────────────────────────────────────────────────────
  //  DATA — LOAD CONFIGS FOR SELECTED COMPANY
  // ─────────────────────────────────────────────────────────
  async function loadConfigs(companyId) {
    const metricHost = document.getElementById('metric-strip');
    metricHost.style.display = 'none';
    RewstDOM.showTableSkeleton('#configs-host', 6);

    try {
      const result = await rewst.runWorkflowSmart(CONFIGS_WORKFLOW_ID, { company_id: companyId });
      console.log('[ConfigExplorer] configs workflow raw result:', result);

      let data = result?.output;
      let configs = Array.isArray(data) ? data : data?.configs;
      if (!Array.isArray(configs) && data && typeof data === 'object') {
        configs = data.ordered_configs || data.results || data.rows || data.data
          || Object.values(data).find(v => Array.isArray(v));
      }

      if (!Array.isArray(configs)) {
        const executionSucceeded = result?.success === true
          || result?.execution?.status === 'succeeded';
        const outputIsEmpty = !data || (typeof data === 'object' && Object.keys(data).length === 0);

        if (executionSucceeded && outputIsEmpty) {
          // The workflow ran fine but set no output at all — this usually
          // means its "for each config" loop found zero matches for this
          // company and never wrote the output variable, rather than
          // writing configs: []. Treat it as "no configs" instead of
          // erroring, since from the tech's perspective this customer
          // genuinely has nothing on file.
          console.warn('[ConfigExplorer] Configs workflow returned empty output for company_id ' + companyId + ' — treating as zero configs.', result);
          configs = [];
        } else {
          console.error('[ConfigExplorer] Unrecognized configs output shape:', result);
          throw new Error('Workflow ran but returned no recognizable configs list — check the console for the raw output shape.');
        }
      }

      const normalized = configs.map(normalizeConfig);

      // One-time heads-up if the workflow's output genuinely doesn't include
      // type/status yet (current known state — see file header comment).
      // Doesn't fire once the workflow is updated to return full objects.
      if (normalized.length > 0 && normalized.every(c => !c.type && !c.status)) {
        RewstDOM.showWarning(
          "This workflow doesn't return config type/status details yet — showing names only until its output step is updated.",
          6000
        );
      }

      currentConfigs = normalized;
      renderMetrics(normalized);
      renderConfigsBody();

    } catch (err) {
      console.error('[ConfigExplorer] loadConfigs failed:', err);
      RewstDOM.showError('Could not load configurations for this customer.');
      document.getElementById('configs-host').innerHTML =
        errorPromptHtml(`Failed to load configurations: ${err.message || 'unknown error'}`);
    }
  }

  function renderMetrics(configs) {
    const host = document.getElementById('metric-strip');
    host.innerHTML = '';
    host.style.display = 'grid';

    const distinctTypes = new Set(configs.map(c => c.type).filter(Boolean));
    const activeCount = configs.filter(c => (c.status || '').toLowerCase() === 'active').length;

    let mostRecentIso = null;
    for (const c of configs) {
      const iso = c.lastUpdated;
      if (iso && (!mostRecentIso || iso > mostRecentIso)) mostRecentIso = iso;
    }

    host.appendChild(RewstDOM.createMetricCard({
      title: 'Total Configs',
      value: String(configs.length),
      subtitle: `${activeCount} active`,
      icon: 'dns',
      color: 'teal',
      cardClass: 'card-accent-teal',
      solidBackground: false,
    }));

    host.appendChild(RewstDOM.createMetricCard({
      title: 'Config Types',
      value: String(distinctTypes.size),
      subtitle: 'distinct types on file',
      icon: 'category',
      color: 'fandango',
      cardClass: 'card-accent-fandango',
      solidBackground: false,
    }));

    host.appendChild(RewstDOM.createMetricCard({
      title: 'Most Recent Update',
      value: fmtDate(mostRecentIso) || '—',
      subtitle: 'across all configs',
      icon: 'update',
      color: 'success',
      cardClass: 'card-accent-success',
      solidBackground: false,
    }));
  }

  // ─────────────────────────────────────────────────────────
  //  VIEW DISPATCHER — Table vs Grouped (by Type / by Status)
  // ─────────────────────────────────────────────────────────
  function renderConfigsBody() {
    const host = document.getElementById('configs-host');
    host.innerHTML = '';

    if (!currentConfigs || currentConfigs.length === 0) {
      host.innerHTML = errorPromptHtml('This customer has no configurations on file.');
      return;
    }

    const wrap = document.createElement('div');
    wrap.appendChild(renderConfigsViewToggle());

    if (ConfigExplorerState.view === 'grouped') {
      wrap.appendChild(renderGroupedView(currentConfigs, ConfigExplorerState.groupBy));
    } else {
      wrap.appendChild(buildConfigsTable(currentConfigs));
    }

    host.appendChild(wrap);
  }

  function renderConfigsViewToggle() {
    const wrap = document.createElement('div');
    wrap.className = 'flex items-center justify-between mb-4 flex-wrap gap-3';

    const toggle = document.createElement('div');
    toggle.className = 'inline-flex rounded-md border-2 border-rewst-light-gray overflow-hidden bg-white dark:bg-gray-800';

    const makeBtn = (view, label, icon) => {
      const btn = document.createElement('button');
      btn.dataset.view = view;
      const isActive = ConfigExplorerState.view === view;
      btn.className = isActive
        ? 'flex items-center gap-2 px-4 py-2 text-sm font-medium bg-rewst-teal text-white'
        : 'flex items-center gap-2 px-4 py-2 text-sm font-medium bg-white dark:bg-gray-800 text-rewst-dark-gray dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors';
      btn.innerHTML = `<span class="material-icons" style="font-size:18px;">${icon}</span><span>${label}</span>`;
      return btn;
    };

    toggle.appendChild(makeBtn('table', 'Table', 'view_list'));
    toggle.appendChild(makeBtn('grouped', 'Grouped', 'view_module'));

    toggle.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-view]');
      if (!btn) return;
      const view = btn.dataset.view;
      if (view === ConfigExplorerState.view) return;
      ConfigExplorerState.view = view;
      try { localStorage.setItem('rewst-config-explorer-view', view); } catch (e) { /* private mode */ }
      renderConfigsBody();
    });

    wrap.appendChild(toggle);

    if (ConfigExplorerState.view === 'grouped') {
      const groupToggle = document.createElement('div');
      groupToggle.className = 'inline-flex rounded-md border-2 border-rewst-light-gray overflow-hidden bg-white dark:bg-gray-800';

      const makeGroupBtn = (field, label) => {
        const btn = document.createElement('button');
        btn.dataset.groupby = field;
        const isActive = ConfigExplorerState.groupBy === field;
        btn.className = isActive
          ? 'px-3 py-2 text-sm font-medium bg-rewst-light-teal text-white'
          : 'px-3 py-2 text-sm font-medium bg-white dark:bg-gray-800 text-rewst-dark-gray dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors';
        btn.textContent = label;
        return btn;
      };

      groupToggle.appendChild(makeGroupBtn('type', 'By Type'));
      groupToggle.appendChild(makeGroupBtn('status', 'By Status'));

      groupToggle.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-groupby]');
        if (!btn) return;
        const field = btn.dataset.groupby;
        if (field === ConfigExplorerState.groupBy) return;
        ConfigExplorerState.groupBy = field;
        try { localStorage.setItem('rewst-config-explorer-groupby', field); } catch (e) { /* private mode */ }
        renderConfigsBody();
      });

      wrap.appendChild(groupToggle);
    }

    return wrap;
  }

  // ─────────────────────────────────────────────────────────
  //  TABLE VIEW
  // ─────────────────────────────────────────────────────────
  function buildConfigsTable(configs) {
    // configs is already normalized (see normalizeConfig) — flat fields,
    // type/status/dates will be null until the workflow's output includes them.
    const tableData = configs.map(c => ({
      id: c.id,
      name: c.name,
      type: c.type,
      status: c.status,
      lastUpdated: c.lastUpdated,
      updatedBy: c.updatedBy || '—',
      dateEntered: c.dateEntered,
      actions: c.id, // not displayed directly — transform below builds the real cell
    }));

    const table = RewstDOM.createTable(tableData, {
      title: `Configurations — ${esc(selectedCompany?.label || '')}`,
      columns: ['name', 'type', 'status', 'lastUpdated', 'updatedBy', 'dateEntered', 'actions'],
      headers: {
        name: 'Name',
        type: 'Type',
        status: 'Status',
        lastUpdated: 'Last Updated',
        updatedBy: 'Updated By',
        dateEntered: 'Date Entered',
        actions: 'Actions',
      },
      transforms: {
        type: (val) => typeBadge(val),
        status: (val) => statusBadge(val),
        lastUpdated: (val) => fmtDate(val) || '—',
        dateEntered: (val) => fmtDate(val) || '—',
        actions: (val, row) => actionsCellHtml(row),
      },
      filters: {
        type: { label: 'Type', type: 'dropdown' },
        status: { label: 'Status', type: 'dropdown' },
      },
      defaultSort: { column: 'lastUpdated', direction: 'desc' },
      searchable: true,
      sortable: true,
      pagination: 15,
      paginationOptions: [15, 25, 50, 100],
    });

    // Delegated click handler for the Actions column — attached to the
    // outer table element, which stays in the DOM across internal
    // sort/filter/paginate re-renders (only the rows inside get rebuilt).
    table.addEventListener('click', handleConfigActionClick);

    return table;
  }

  // ─────────────────────────────────────────────────────────
  //  GROUPED VIEW — read-only columns by Type or Status (no drag/drop,
  //  since there's no backing workflow yet to write a change back to
  //  ConnectWise from a drop event)
  // ─────────────────────────────────────────────────────────
  function renderGroupedView(configs, groupBy) {
    const noValueLabel = groupBy === 'type' ? 'No Type' : 'No Status';
    const groups = {};
    configs.forEach(c => {
      const key = c[groupBy] || noValueLabel;
      if (!groups[key]) groups[key] = [];
      groups[key].push(c);
    });

    const groupKeys = Object.keys(groups)
      .filter(k => k !== noValueLabel)
      .sort((a, b) => groups[b].length - groups[a].length);
    if (groups[noValueLabel]) groupKeys.push(noValueLabel);

    const grid = document.createElement('div');
    grid.className = 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4';

    groupKeys.forEach(key => {
      const items = groups[key];

      const col = document.createElement('div');
      col.className = 'flex flex-col bg-gray-50 dark:bg-gray-900 rounded-lg p-3';

      const header = document.createElement('div');
      header.className = 'flex items-center justify-between mb-3 px-1 gap-2';
      const badgeHtml = key === noValueLabel
        ? `<span class="text-sm font-semibold text-rewst-gray dark:text-gray-400">${esc(key)}</span>`
        : (groupBy === 'type' ? typeBadge(key) : statusBadge(key));
      header.innerHTML = `
        <div class="min-w-0 truncate">${badgeHtml}</div>
        <span class="text-xs text-rewst-gray bg-white dark:bg-gray-800 px-2 py-0.5 rounded-full border border-gray-200 dark:border-gray-700 flex-shrink-0">${items.length}</span>
      `;
      col.appendChild(header);

      const stack = document.createElement('div');
      stack.className = 'flex flex-col gap-2';
      items.forEach(c => stack.appendChild(configCard(c)));
      col.appendChild(stack);

      grid.appendChild(col);
    });

    grid.addEventListener('click', handleConfigActionClick);

    return grid;
  }

  function configCard(config) {
    const card = document.createElement('div');
    card.className = 'bg-white dark:bg-gray-800 rounded-md p-3 shadow-sm border border-gray-100 dark:border-gray-700';

    const idAttr = esc(String(config.id ?? ''));
    const nameAttr = esc(config.name || '');

    card.innerHTML = `
      <div class="flex items-start justify-between gap-2 mb-2">
        <p class="text-sm font-medium text-rewst-dark-gray dark:text-white break-words">${esc(config.name)}</p>
        <div class="flex items-center gap-1 flex-shrink-0">
          <button type="button" class="p-1 rounded hover:bg-rewst-light dark:hover:bg-gray-700 text-rewst-gray dark:text-gray-400 hover:text-orange-500 transition-colors" data-config-action="deactivate" data-config-id="${idAttr}" data-config-name="${nameAttr}" title="Deactivate configuration">
            <span class="material-icons" style="font-size:16px;">power_settings_new</span>
          </button>
          <button type="button" class="p-1 rounded hover:bg-rewst-light dark:hover:bg-gray-700 text-rewst-gray dark:text-gray-400 hover:text-rewst-error transition-colors" data-config-action="delete" data-config-id="${idAttr}" data-config-name="${nameAttr}" title="Delete configuration">
            <span class="material-icons" style="font-size:16px;">delete_outline</span>
          </button>
        </div>
      </div>
      <div class="flex items-center gap-1.5 flex-wrap">
        ${typeBadge(config.type)}
        ${statusBadge(config.status)}
      </div>
      ${config.lastUpdated ? `<p class="text-xs text-rewst-gray dark:text-gray-500 mt-2">Updated ${esc(fmtDate(config.lastUpdated))}</p>` : ''}
    `;

    return card;
  }

  // ─────────────────────────────────────────────────────────
  //  BOOT
  // ─────────────────────────────────────────────────────────
  await loadCompanies();
});
