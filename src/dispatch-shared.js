// ============================================
// DISPATCH MANAGER — SHARED DATA LAYER
// ============================================
// This is the PSA abstraction layer. Nothing outside this file should ever
// call a PSA-specific workflow directly. Instead, callers ask for one of
// five "roles" (GET_TICKETS, GET_TECHNICIANS, GET_SCHEDULE, ASSIGN_TICKET,
// SCHEDULE_APPOINTMENT) and this layer resolves that role to whatever
// workflow the current org has configured for it. A different MSP on a
// different PSA points the same five roles at different workflows via the
// dispatch_psa_config org variable — no app code changes.
//
// Today (Autotask, Acme): the intended underlying actions per role are
//   GET_TICKETS            -> [REWST - TASK] PSA-Datto: List Ticket Data
//   GET_TECHNICIANS         -> wraps datto_psa.Resources_QuerySearch (isActive eq true)
//   GET_SCHEDULE            -> wraps datto_psa.Appointments_QueryFilter
//   ASSIGN_TICKET           -> wraps datto_psa.Tickets_PatchEntity (assignedResourceID)
//   SCHEDULE_APPOINTMENT    -> wraps datto_psa.Appointments_CreateEntity / _PatchEntity
// None of that is hardcoded here — see the "PSA ADAPTER" section below.
//
// Until the real wrapper workflows exist in Rewst, any unconfigured role
// falls back to generated stub data (flagged with _stub: true) so every
// page in this app is fully exercisable end to end. Swapping in a real
// workflow ID in Settings is the only thing that changes that.

const DISPATCH_CONFIG_VAR_NAME = 'dispatch_psa_config';
const DISPATCH_CONFIG_VAR_CATEGORY = 'general';
const DISPATCH_ROSTER_VAR_NAME = 'dispatch_tech_roster';
const DISPATCH_ROSTER_VAR_CATEGORY = 'general';

// The five workflow "roles" this app depends on, plus human-readable copy
// for the Settings page. Order here drives render order in Settings.
const WORKFLOW_ROLES = [
  { key: 'GET_TICKETS', label: 'Get Tickets', hint: 'Returns open/assigned tickets for this org (e.g. PSA-Datto: List Ticket Data).' },
  { key: 'GET_TECHNICIANS', label: 'Get Technicians', hint: 'Returns active PSA resources/technicians (e.g. wraps Resources_QuerySearch).' },
  { key: 'GET_SCHEDULE', label: 'Get Schedule', hint: 'Returns dispatch appointments (e.g. wraps Appointments_QueryFilter).' },
  { key: 'ASSIGN_TICKET', label: 'Assign Ticket', hint: 'Reassigns a ticket to a resource (e.g. wraps Tickets_PatchEntity).' },
  { key: 'SCHEDULE_APPOINTMENT', label: 'Schedule Appointment', hint: 'Creates a dispatch calendar block (e.g. wraps Appointments_CreateEntity).' },
];

// ─────────────────────────────────────────────────────────
//  BADGE TOKENS (self-contained — see CLAUDE.md Badge Token System)
// ─────────────────────────────────────────────────────────
const DISPATCH_BADGE_STYLES = {
  teal:     'color: var(--badge-teal-text);     background-color: var(--badge-teal-bg);',
  fandango: 'color: var(--badge-fandango-text); background-color: var(--badge-fandango-bg);',
  orange:   'color: var(--badge-orange-text);   background-color: var(--badge-orange-bg);',
  success:  'color: var(--badge-success-text);  background-color: var(--badge-success-bg);',
  error:    'color: var(--badge-error-text);    background-color: var(--badge-error-bg);',
  gray:     'color: var(--badge-gray-text);     background-color: var(--badge-gray-bg);',
};
const DISPATCH_BADGE_HEX = {
  teal: '#009490', fandango: '#B0227A', orange: '#E8792F',
  success: '#2E9E5B', error: '#D3453C', gray: '#8096b4',
};
function _dBadge(text, colorKey) {
  if (text === null || text === undefined || text === '') return '';
  const style = DISPATCH_BADGE_STYLES[colorKey] || DISPATCH_BADGE_STYLES.gray;
  return `<span class="badge" style="${style}">${_dEsc(text)}</span>`;
}
function _dEsc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const PRIORITY_COLOR = { Critical: 'error', High: 'orange', Medium: 'teal', Low: 'gray' };
const PRIORITY_SORT = { Critical: 1, High: 2, Medium: 3, Low: 4 };
const TIER_COLOR = { L3: 'fandango', L2: 'teal', Other: 'gray' };

// ─────────────────────────────────────────────────────────
//  DATE / TIME FORMATTING
// ─────────────────────────────────────────────────────────
function _dParseDate(v) {
  if (!v) return null;
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : d;
}
function fmtDateTime(v) {
  const d = _dParseDate(v);
  if (!d) return '—';
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
function fmtDateShort(v) {
  const d = _dParseDate(v);
  if (!d) return '—';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
function fmtTime(v) {
  const d = _dParseDate(v);
  if (!d) return '—';
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}
function daysOverdue(dueDateTime) {
  const d = _dParseDate(dueDateTime);
  if (!d) return null;
  const diffMs = Date.now() - d.getTime();
  return diffMs / (1000 * 60 * 60 * 24);
}

// ─────────────────────────────────────────────────────────
//  GENERIC DEFENSIVE ARRAY EXTRACTION
//  Same shape as HaloPSA Asset Manager's extractArray() — the real
//  workflow output schemas for the four GET_* roles don't exist yet, so
//  don't assume a top-level key name.
// ─────────────────────────────────────────────────────────
function _dGetByPath(obj, path) {
  return path.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
}
function _dFirstArray(data, depth, skipKeys) {
  if (depth < 0 || !data || typeof data !== 'object') return null;
  for (const [key, val] of Object.entries(data)) {
    if (skipKeys && skipKeys.includes(key)) continue;
    if (Array.isArray(val)) return val;
  }
  for (const val of Object.values(data)) {
    if (val && typeof val === 'object') {
      const found = _dFirstArray(val, depth - 1, skipKeys);
      if (found) return found;
    }
  }
  return null;
}
function extractArray(result, preferredKeys = []) {
  const data = result && result.output !== undefined ? result.output : result;
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') {
    for (const key of preferredKeys) {
      const val = key.includes('.') ? _dGetByPath(data, key) : data[key];
      if (Array.isArray(val)) return val;
    }
  }
  return _dFirstArray(data, 3, ['options']) || [];
}
function pick(obj, keys, fallback = null) {
  for (const k of keys) {
    if (obj && obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  }
  return fallback;
}

// ─────────────────────────────────────────────────────────
//  APPOINTMENT ↔ TICKET LINK CONVENTION
//  Appointments have no native ticketID field (confirmed against Autotask's
//  Appointments entity). Decision (2026-07-30): embed the ticket id in the
//  description, prefixed "Ticket #<id>: ". This is the ONE place that
//  format is read or written — every caller goes through these two helpers.
// ─────────────────────────────────────────────────────────
const APPT_TICKET_PREFIX_RE = /^Ticket #([^:]+):\s*/i;
function formatApptDescription(ticketId, note) {
  const prefix = ticketId ? `Ticket #${ticketId}: ` : '';
  return `${prefix}${note || ''}`.trim();
}
function parseApptTicketId(appt) {
  const desc = String(appt?.description || '');
  const m = desc.match(APPT_TICKET_PREFIX_RE);
  return m ? m[1] : null;
}

// ─────────────────────────────────────────────────────────
//  DISPATCH_PSA_CONFIG — org variable holding the 5 workflow-role IDs
//  Same CRUD shape as RoadmapData in pages/roadmap.js.
// ─────────────────────────────────────────────────────────
const DispatchConfig = {
  _cachedVar: null,
  data: { roles: {} }, // { GET_TICKETS: { workflowId: '...' }, ... }

  async load() {
    const myOrgId = rewst.orgId;
    const matches = await rewst.getOrgVariablesWithOrgByName(DISPATCH_CONFIG_VAR_NAME, myOrgId);
    const variable = matches.find(v => v.organization?.id === myOrgId) || null;

    if (!variable) {
      debugLog('[Dispatch] dispatch_psa_config not found, seeding empty config');
      await this._seed();
      this.data = { roles: {} };
      return this.data;
    }

    this._cachedVar = variable;
    this.data = this._parseValue(variable.value);
    if (!this.data || typeof this.data !== 'object') this.data = { roles: {} };
    if (!this.data.roles) this.data.roles = {};
    return this.data;
  },

  async save(nextData) {
    this.data = nextData;
    let variable = this._cachedVar;

    if (!variable) {
      const myOrgId = rewst.orgId;
      const matches = await rewst.getOrgVariablesWithOrgByName(DISPATCH_CONFIG_VAR_NAME, myOrgId);
      variable = matches.find(v => v.organization?.id === myOrgId) || null;
      if (!variable) return this._seed(nextData);
      this._cachedVar = variable;
    }

    const mutation = `
      mutation updateDispatchConfig($orgVariables: [OrgVariableUpdateInput!]!) {
        updateOrgVariables(orgVariables: $orgVariables) { id name value category cascade orgId updatedAt }
      }
    `;
    const input = {
      id: variable.id,
      name: variable.name,
      value: JSON.stringify(nextData),
      category: variable.category,
      cascade: variable.cascade,
      orgId: variable.organization?.id || variable.orgId || rewst.orgId,
    };
    const result = await rewst._graphql('updateDispatchConfig', mutation, { orgVariables: [input] });
    if (result?.updateOrgVariables?.[0]) this._cachedVar = result.updateOrgVariables[0];
    return this._cachedVar;
  },

  async _seed(initial = { roles: {} }) {
    const mutation = `
      mutation createDispatchConfig($orgVariable: OrgVariableCreateInput!) {
        createOrgVariable(orgVariable: $orgVariable) { id name value category cascade orgId createdAt updatedAt }
      }
    `;
    const input = {
      name: DISPATCH_CONFIG_VAR_NAME,
      value: JSON.stringify(initial),
      category: DISPATCH_CONFIG_VAR_CATEGORY,
      cascade: false,
      orgId: rewst.orgId,
    };
    const result = await rewst._graphql('createDispatchConfig', mutation, { orgVariable: input });
    this._cachedVar = result?.createOrgVariable || null;
    return this._cachedVar;
  },

  _parseValue(value) {
    if (value && typeof value === 'object') return value;
    if (!value || value === 'null') return { roles: {} };
    if (typeof value === 'string') {
      try { return JSON.parse(value) || { roles: {} }; }
      catch (e) { debugError('[Dispatch] failed to parse dispatch_psa_config', e); return { roles: {} }; }
    }
    return { roles: {} };
  },

  workflowIdFor(role) {
    return this.data?.roles?.[role]?.workflowId || null;
  },
};

// ─────────────────────────────────────────────────────────
//  DISPATCH_TECH_ROSTER — org variable holding manual tech metadata
//  (tier, weekly capacity, active) that no PSA reliably exposes. Same CRUD
//  shape as DispatchConfig above.
// ─────────────────────────────────────────────────────────
const TechRoster = {
  _cachedVar: null,
  rows: [], // [{ id (PSA resource id, string), name, tier: 'L2'|'L3'|'Other', capacityHoursPerWeek, active }]

  async load() {
    const myOrgId = rewst.orgId;
    const matches = await rewst.getOrgVariablesWithOrgByName(DISPATCH_ROSTER_VAR_NAME, myOrgId);
    const variable = matches.find(v => v.organization?.id === myOrgId) || null;

    if (!variable) {
      debugLog('[Dispatch] dispatch_tech_roster not found, seeding empty roster');
      await this._seed();
      this.rows = [];
      return this.rows;
    }

    this._cachedVar = variable;
    this.rows = this._parseValue(variable.value);
    return this.rows;
  },

  async save(nextRows) {
    this.rows = nextRows;
    let variable = this._cachedVar;

    if (!variable) {
      const myOrgId = rewst.orgId;
      const matches = await rewst.getOrgVariablesWithOrgByName(DISPATCH_ROSTER_VAR_NAME, myOrgId);
      variable = matches.find(v => v.organization?.id === myOrgId) || null;
      if (!variable) return this._seed(nextRows);
      this._cachedVar = variable;
    }

    const mutation = `
      mutation updateDispatchRoster($orgVariables: [OrgVariableUpdateInput!]!) {
        updateOrgVariables(orgVariables: $orgVariables) { id name value category cascade orgId updatedAt }
      }
    `;
    const input = {
      id: variable.id,
      name: variable.name,
      value: JSON.stringify(nextRows),
      category: variable.category,
      cascade: variable.cascade,
      orgId: variable.organization?.id || variable.orgId || rewst.orgId,
    };
    const result = await rewst._graphql('updateDispatchRoster', mutation, { orgVariables: [input] });
    if (result?.updateOrgVariables?.[0]) this._cachedVar = result.updateOrgVariables[0];
    return this._cachedVar;
  },

  async _seed(initial = []) {
    const mutation = `
      mutation createDispatchRoster($orgVariable: OrgVariableCreateInput!) {
        createOrgVariable(orgVariable: $orgVariable) { id name value category cascade orgId createdAt updatedAt }
      }
    `;
    const input = {
      name: DISPATCH_ROSTER_VAR_NAME,
      value: JSON.stringify(initial),
      category: DISPATCH_ROSTER_VAR_CATEGORY,
      cascade: false,
      orgId: rewst.orgId,
    };
    const result = await rewst._graphql('createDispatchRoster', mutation, { orgVariable: input });
    this._cachedVar = result?.createOrgVariable || null;
    return this._cachedVar;
  },

  _parseValue(value) {
    if (Array.isArray(value)) return value;
    if (!value || value === 'null') return [];
    if (typeof value === 'string') {
      try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; }
      catch (e) { debugError('[Dispatch] failed to parse dispatch_tech_roster', e); return []; }
    }
    return [];
  },

  byId(id) {
    return this.rows.find(r => String(r.id) === String(id)) || null;
  },
};

// ─────────────────────────────────────────────────────────
//  PSA ADAPTER — resolves each of the 5 roles to a configured workflow,
//  calls it with an explicitly-resolved trigger (never runWorkflowSmart —
//  see HaloPSA Asset Manager's "every customer loaded Acme's own data"
//  history for why implicit trigger selection is unsafe), and falls back
//  to generated stub data with a console warning + a flagged _stub record
//  when a role isn't configured yet or the call fails.
// ─────────────────────────────────────────────────────────
const PSAAdapter = {
  configWarnings: [],

  async callRole(role, inputData = {}) {
    const workflowId = DispatchConfig.workflowIdFor(role);
    if (!workflowId) {
      throw new Error(`Role ${role} has no workflow configured yet (see Settings).`);
    }
    const triggers = await rewst.getWorkflowTriggers(workflowId);
    if (!triggers || triggers.length === 0) {
      throw new Error(`Workflow configured for ${role} has no triggers.`);
    }
    let trigger = null, instance = null;
    for (const t of triggers) {
      if (!t.enabled) continue;
      const inst = (t.orgInstances || []).find(i => i.orgId === rewst.orgId);
      if (inst) { trigger = t; instance = inst; break; }
    }
    if (!trigger || !instance) {
      throw new Error(`Workflow configured for ${role} isn't activated for this org yet.`);
    }
    return await rewst.runWorkflowWithTrigger(instance.id, trigger.id, inputData, { orgId: rewst.orgId });
  },

  // ---- GET_TICKETS ----
  async getTickets() {
    try {
      const result = await this.callRole('GET_TICKETS', {});
      const raw = extractArray(result, ['tickets', 'ticket_data', 'items']);
      if (raw.length === 0) throw new Error('empty');
      return raw.map(normalizeTicket);
    } catch (err) {
      this._warnStub('GET_TICKETS', err);
      return generateStubTickets();
    }
  },

  // ---- GET_TECHNICIANS ----
  async getTechnicians() {
    let live = [];
    try {
      const result = await this.callRole('GET_TECHNICIANS', {});
      const raw = extractArray(result, ['resources', 'members', 'items']);
      live = raw.map(normalizePsaResource);
    } catch (err) {
      this._warnStub('GET_TECHNICIANS', err);
    }

    // Roster is the source of truth for tier/capacity/active — merge live
    // PSA data (name/email freshness) on top of it where ids match, but a
    // roster entry with no matching live record still shows up (keeps the
    // app usable before GET_TECHNICIANS exists at all).
    if (TechRoster.rows.length === 0 && live.length === 0) {
      return generateStubTechnicians();
    }
    if (TechRoster.rows.length === 0) {
      // No roster configured yet — surface live PSA techs as "Other" tier
      // so the app is still usable, but flag it since tier isn't real.
      return live.map(t => ({ ...t, tier: 'Other', capacityHoursPerWeek: 40, active: true, _tierUnconfigured: true }));
    }
    return TechRoster.rows.map(rosterRow => {
      const liveMatch = live.find(l => String(l.id) === String(rosterRow.id));
      return {
        id: rosterRow.id,
        name: rosterRow.name || liveMatch?.name || `Resource ${rosterRow.id}`,
        email: liveMatch?.email || rosterRow.email || null,
        tier: rosterRow.tier || 'Other',
        capacityHoursPerWeek: Number(rosterRow.capacityHoursPerWeek) || 40,
        active: rosterRow.active !== false,
      };
    });
  },

  // ---- GET_SCHEDULE ----
  async getSchedule({ start, end } = {}) {
    try {
      const result = await this.callRole('GET_SCHEDULE', { start, end });
      const raw = extractArray(result, ['appointments', 'items']);
      return raw.map(normalizeAppointment);
    } catch (err) {
      this._warnStub('GET_SCHEDULE', err);
      return generateStubAppointments();
    }
  },

  // ---- ASSIGN_TICKET ----
  async assignTicket(ticketId, resourceId, extra = {}) {
    const workflowId = DispatchConfig.workflowIdFor('ASSIGN_TICKET');
    if (!workflowId) {
      debugWarn('[Dispatch] ASSIGN_TICKET not configured — simulating assignment locally only.');
      return { simulated: true };
    }
    return await this.callRole('ASSIGN_TICKET', { ticket_id: ticketId, resource_id: resourceId, ...extra });
  },

  // ---- SCHEDULE_APPOINTMENT ----
  async scheduleAppointment({ title, resourceId, startDateTime, endDateTime, ticketId, note }) {
    const workflowId = DispatchConfig.workflowIdFor('SCHEDULE_APPOINTMENT');
    const description = formatApptDescription(ticketId, note);
    if (!workflowId) {
      debugWarn('[Dispatch] SCHEDULE_APPOINTMENT not configured — simulating locally only.');
      return { simulated: true, id: `stub-${Date.now()}`, title, resourceID: resourceId, startDateTime, endDateTime, description };
    }
    return await this.callRole('SCHEDULE_APPOINTMENT', {
      title, resource_id: resourceId, start_date_time: startDateTime, end_date_time: endDateTime, description,
    });
  },

  _warnStub(role, err) {
    const msg = `[Dispatch] ${role} unavailable (${err?.message || err}) — using stub data. Configure this role in Settings once the wrapper workflow exists.`;
    debugWarn(msg);
    if (!this.configWarnings.includes(role)) this.configWarnings.push(role);
  },
};

// ─────────────────────────────────────────────────────────
//  NORMALIZERS — real GET_TICKETS/GET_TECHNICIANS/GET_SCHEDULE output
//  schemas don't exist yet (no wrapper workflows built). These are
//  deliberately defensive over multiple plausible key names rather than
//  assuming one shape, per this codebase's "never assume, verify real
//  data" convention — tighten once a real workflow's output is captured.
// ─────────────────────────────────────────────────────────
function normalizeTicket(raw) {
  const id = pick(raw, ['id', 'ticketNumber', 'ticket_id', 'ticketId']);
  return {
    id: String(id),
    title: pick(raw, ['title', 'subject', 'ticket_title'], '(untitled ticket)'),
    priority: pick(raw, ['priority', 'priorityLabel'], 'Medium'),
    status: pick(raw, ['status', 'statusLabel'], 'New'),
    queue: pick(raw, ['queue', 'queueName', 'board'], null),
    dueDateTime: pick(raw, ['dueDateTime', 'due_date_time', 'slaDate', 'due_date']),
    createDateTime: pick(raw, ['createDateTime', 'create_date_time', 'createDate']),
    assignedResourceId: pick(raw, ['assignedResourceID', 'assignedResourceId', 'assigned_resource_id', 'technicianId']),
    companyName: pick(raw, ['companyName', 'company_name', 'accountName'], null),
    _raw: raw,
  };
}
function normalizePsaResource(raw) {
  const id = pick(raw, ['id', 'resourceId', 'resource_id']);
  const first = pick(raw, ['firstName', 'first_name'], '');
  const last = pick(raw, ['lastName', 'last_name'], '');
  const name = pick(raw, ['name']) || `${first} ${last}`.trim() || `Resource ${id}`;
  return {
    id: String(id),
    name,
    email: pick(raw, ['email']),
    isActive: raw?.isActive !== false,
  };
}
function normalizeAppointment(raw) {
  return {
    id: String(pick(raw, ['id', 'appointmentId'])),
    title: pick(raw, ['title'], '(untitled appointment)'),
    description: pick(raw, ['description'], ''),
    resourceId: String(pick(raw, ['resourceID', 'resourceId', 'resource_id'])),
    startDateTime: pick(raw, ['startDateTime', 'start_date_time']),
    endDateTime: pick(raw, ['endDateTime', 'end_date_time']),
    ticketId: parseApptTicketId(raw),
    _raw: raw,
  };
}

// ─────────────────────────────────────────────────────────
//  STUB DATA GENERATORS — only used when a role isn't configured/reachable
//  yet, so every page renders something real-looking end to end before the
//  Autotask wrapper workflows exist in Rewst.
// ─────────────────────────────────────────────────────────
function generateStubTechnicians() {
  return [
    { id: 'stub-1', name: 'Jordan Reyes', tier: 'L3', capacityHoursPerWeek: 40, active: true, _stub: true },
    { id: 'stub-2', name: 'Sam Whitfield', tier: 'L3', capacityHoursPerWeek: 40, active: true, _stub: true },
    { id: 'stub-3', name: 'Casey Lin', tier: 'L2', capacityHoursPerWeek: 35, active: true, _stub: true },
  ];
}
function generateStubTickets() {
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const companies = ['Acme Corp', 'Northwind Traders', 'Globex', 'Initech'];
  const titles = [
    'Email delivery delayed', 'New user onboarding', 'Printer offline in accounting',
    'VPN connection drops intermittently', 'Server disk space warning', 'Password reset request',
    'Firewall rule review', 'Laptop replacement', 'M365 license question', 'Network switch alert',
  ];
  const stub = [];
  for (let i = 0; i < 14; i++) {
    const assigned = i % 3 === 0 ? null : `stub-${(i % 3) + 1}`;
    stub.push({
      id: `T-${1000 + i}`,
      title: titles[i % titles.length],
      priority: ['Critical', 'High', 'Medium', 'Low'][i % 4],
      status: assigned ? 'In Progress' : 'New',
      queue: i % 2 === 0 ? 'Service Desk' : 'Projects',
      dueDateTime: new Date(now + (i % 4 === 0 ? -1 : 2) * day).toISOString(),
      createDateTime: new Date(now - i * day * 0.5).toISOString(),
      assignedResourceId: assigned,
      companyName: companies[i % companies.length],
      _stub: true,
    });
  }
  return stub;
}
function generateStubAppointments() {
  const now = Date.now();
  const hour = 60 * 60 * 1000;
  const stub = [];
  for (let i = 0; i < 6; i++) {
    const start = new Date(now + i * 8 * hour);
    const end = new Date(start.getTime() + 2 * hour);
    stub.push({
      id: `A-${200 + i}`,
      title: i % 2 === 0 ? 'On-site visit' : 'Scheduled maintenance window',
      description: formatApptDescription(`100${i}`, 'Stub appointment'),
      resourceId: `stub-${(i % 3) + 1}`,
      startDateTime: start.toISOString(),
      endDateTime: end.toISOString(),
      ticketId: `100${i}`,
      _stub: true,
    });
  }
  return stub;
}

// ─────────────────────────────────────────────────────────
//  ASSIGNMENT SCORING — simple, transparent, rule-based (not ML), so it's
//  instantly tunable in this file rather than buried in a workflow. Scores
//  by current open-ticket load vs. weekly capacity; a Critical/High ticket
//  prefers an available L3 if one has headroom.
// ─────────────────────────────────────────────────────────
function currentOpenLoad(tech, tickets) {
  return tickets.filter(t => String(t.assignedResourceId) === String(tech.id) && t.status !== 'Closed' && t.status !== 'Complete').length;
}
// Rough hours-per-open-ticket assumption for headroom scoring — tunable.
const ASSUMED_HOURS_PER_TICKET = 2;
function capacityHeadroom(tech, tickets) {
  const load = currentOpenLoad(tech, tickets);
  return (Number(tech.capacityHoursPerWeek) || 40) - load * ASSUMED_HOURS_PER_TICKET;
}
function suggestTechFor(ticket, technicians, tickets) {
  const active = technicians.filter(t => t.active !== false);
  if (active.length === 0) return null;

  const scored = active.map(t => ({ tech: t, headroom: capacityHeadroom(t, tickets) }));
  scored.sort((a, b) => b.headroom - a.headroom);

  const wantsL3 = ticket.priority === 'Critical' || ticket.priority === 'High';
  if (wantsL3) {
    const l3WithHeadroom = scored.filter(s => s.tech.tier === 'L3' && s.headroom > 0);
    if (l3WithHeadroom.length > 0) return l3WithHeadroom[0].tech;
  }
  return scored[0].tech;
}

// ─────────────────────────────────────────────────────────
//  DISPATCH_STATE — in-memory cache for the currently-loaded data. All 4
//  pages read from here rather than each fetching independently.
// ─────────────────────────────────────────────────────────
const DispatchState = {
  technicians: [],
  tickets: [],
  appointments: [],
  appointmentsLoaded: false,
  loaded: false,

  async refreshAll({ force = false } = {}) {
    if (this.loaded && !force) return;
    await DispatchConfig.load();
    await TechRoster.load();
    const [technicians, tickets] = await Promise.all([
      PSAAdapter.getTechnicians(),
      PSAAdapter.getTickets(),
    ]);
    this.technicians = technicians;
    this.tickets = tickets;
    this.loaded = true;

    if (PSAAdapter.configWarnings.length > 0) {
      RewstDOM.showWarning(
        `Using demo data for: ${PSAAdapter.configWarnings.join(', ')}. Configure these workflows in Settings once they exist in Rewst.`,
        7000
      );
    }
  },

  async refreshSchedule({ start, end } = {}) {
    this.appointments = await PSAAdapter.getSchedule({ start, end });
    this.appointmentsLoaded = true;
    return this.appointments;
  },
};
window.DispatchState = DispatchState;
