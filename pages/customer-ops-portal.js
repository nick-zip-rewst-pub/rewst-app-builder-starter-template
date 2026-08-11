// ============================================================
// CUSTOMER OPS PORTAL
//
// Phase 1 of a multi-phase build: a faithful reskin of a customer-
// provided wireframe (six pages — Service Catalog, Tickets, Users,
// Assets, Invoices, Reports). Every data table below is static mock
// data matching the wireframe's sample rows. Phase 2 will swap each
// MOCK_* array for a real `rewst.runWorkflowSmart(...)` call once the
// backing Rewst workflows exist — the spots to change are marked
// "PHASE 2" in comments near each page's data source.
//
// Architecture: sidebar + registerPage/navigateTo hybrid pattern (see
// CLAUDE.md "IT Troubleshooting App — Sidebar + registerPage Hybrid
// Template"). Data tables reuse RewstDOM.createTable for its built-in
// search/sort/filter/pagination rather than hand-rolling table logic;
// everything else (sidebar, stat cards, catalog/report cards, tabs,
// tree nav, badges) is hand-rolled to match the wireframe, since
// RewstDOM has no equivalent components for those and this codebase's
// precedent for a custom-themed portal (pages/msp-portal.js) is to
// hand-roll chrome and reuse the shared lib only where it earns its
// keep (see src/customer-ops-theme.css header comment).
// ============================================================

// ─────────────────────────────────────────────────────────
//  SHARED HELPERS
// ─────────────────────────────────────────────────────────

function opsEsc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function opsBadge(text, color) {
  return `<span class="ops-badge ops-badge-${color}">${opsEsc(text)}</span>`;
}

function opsStatCardEl({ label, value, sub, accent }) {
  const el = document.createElement('div');
  el.className = 'ops-stat-card';
  el.innerHTML = `<div class="ops-stat-label">${opsEsc(label)}</div>` +
    `<div class="ops-stat-value${accent ? ' ops-stat-' + accent : ''}">${opsEsc(value)}</div>` +
    (sub ? `<div class="ops-stat-sub">${sub}</div>` : '');
  return el;
}

function opsStatsRow(cards, cols) {
  const row = document.createElement('div');
  row.className = 'ops-stats-row' + (cols === 3 ? ' ops-stats-row-3' : cols === 2 ? ' ops-stats-row-2' : '');
  cards.forEach(c => row.appendChild(opsStatCardEl(c)));
  return row;
}

// Wraps a RewstDOM.createTable() element with a title + right-aligned
// action buttons row, since createTable's own `title` option doesn't
// support extra buttons like "Export" / "Enforce Encryption".
function opsTableCard(tableEl, title, actionsHtml) {
  const wrap = document.createElement('div');
  const header = document.createElement('div');
  header.className = 'ops-table-card-header';
  header.innerHTML = `<span class="ops-table-card-title">${opsEsc(title || '')}</span><div style="display:flex;gap:8px;">${actionsHtml || ''}</div>`;
  wrap.appendChild(header);
  wrap.appendChild(tableEl);
  return wrap;
}

// Any button/link rendered with data-ops-action="..." shows a friendly
// "not wired up yet" toast instead of silently doing nothing — makes
// the Phase 1 → Phase 2 boundary obvious while clicking around.
function opsWirePlaceholderActions(container) {
  container.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ops-action]');
    if (!btn) return;
    e.preventDefault();
    RewstDOM.showInfo(`"${btn.dataset.opsAction}" will call a Rewst workflow once it's built (Phase 2).`, 4000);
  });
}

function opsActionBtn(label, cls) {
  return `<button class="${cls || 'ops-btn-outline'}" data-ops-action="${opsEsc(label)}">${opsEsc(label)}</button>`;
}

// ─────────────────────────────────────────────────────────
//  MOCK DATA — Phase 1. Replace with real workflow calls in Phase 2.
// ─────────────────────────────────────────────────────────

const CATALOG_SECTIONS = [
  {
    key: 'user', title: 'User Management', icon: '👤', iconBg: '#1a2744', accent: '#60a5fa', iconBgVar: '#0d1f3d',
    forms: [
      { icon: '👤', title: 'New User Onboarding', desc: 'Create account, assign M365 license, set up email and groups.', sla: '4 hrs', url: 'https://app.rewst.io/forms/PLACEHOLDER-new-user' },
      { icon: '🚪', title: 'User Offboarding', desc: 'Disable account, revoke licenses, backup mailbox, remove device access.', sla: '2 hrs', url: 'https://app.rewst.io/forms/PLACEHOLDER-offboard' },
      { icon: '🔑', title: 'Password Reset', desc: "Reset a user's password and optionally force change on next login.", sla: '30 min', url: 'https://app.rewst.io/forms/PLACEHOLDER-pw-reset' },
      { icon: '✏️', title: 'Modify User Account', desc: 'Update name, title, department, groups, or license assignments.', sla: '2 hrs', url: 'https://app.rewst.io/forms/PLACEHOLDER-modify-user' },
      { icon: '📱', title: 'MFA Enrollment / Reset', desc: 'Enroll a user in MFA or reset their authenticator registration.', sla: '1 hr', url: 'https://app.rewst.io/forms/PLACEHOLDER-mfa' },
    ],
  },
  {
    key: 'security', title: 'Security', icon: '🛡️', accent: '#f87171', iconBgVar: '#2d0d0d',
    forms: [
      { icon: '🚨', title: 'Report Security Incident', desc: 'Report a breach, phishing attempt, or malware infection for triage.', sla: '15 min', url: 'https://app.rewst.io/forms/PLACEHOLDER-incident' },
      { icon: '🔒', title: 'Isolate Compromised Device', desc: 'Request immediate network isolation of a suspected compromised device.', sla: '15 min', url: 'https://app.rewst.io/forms/PLACEHOLDER-isolate' },
      { icon: '🧱', title: 'Firewall Rule Request', desc: 'Request a new rule, port exception, or IP allowlist/blocklist change.', sla: '4 hrs', url: 'https://app.rewst.io/forms/PLACEHOLDER-firewall' },
      { icon: '🛂', title: 'Conditional Access Exception', desc: 'Request a temporary or permanent exception to a conditional access policy.', sla: '8 hrs', url: 'https://app.rewst.io/forms/PLACEHOLDER-ca-exception' },
    ],
  },
  {
    key: 'hardware', title: 'Hardware & Devices', icon: '💻', accent: '#a78bfa', iconBgVar: '#1f1a2d',
    forms: [
      { icon: '💻', title: 'New Device Setup', desc: 'Provision and enroll a new workstation, laptop, or mobile device.', sla: '1 day', url: 'https://app.rewst.io/forms/PLACEHOLDER-new-device' },
      { icon: '🗑️', title: 'Device Retirement / Wipe', desc: 'Decommission a device, wipe data, remove from MDM and asset records.', sla: '4 hrs', url: 'https://app.rewst.io/forms/PLACEHOLDER-device-retire' },
      { icon: '🖥️', title: 'Hardware Procurement', desc: 'Request a quote or purchase for workstations, monitors, peripherals.', sla: '2 days', url: 'https://app.rewst.io/forms/PLACEHOLDER-hardware-req' },
      { icon: '🖨️', title: 'Printer / Peripheral Setup', desc: 'Configure a new printer or peripheral and deploy drivers to devices.', sla: '4 hrs', url: 'https://app.rewst.io/forms/PLACEHOLDER-printer' },
    ],
  },
  {
    key: 'software', title: 'Software & Licensing', icon: '📦', accent: '#34d399', iconBgVar: '#0d3d2f',
    forms: [
      { icon: '📦', title: 'Software Installation', desc: 'Request installation of approved software on one or more devices via RMM.', sla: '4 hrs', url: 'https://app.rewst.io/forms/PLACEHOLDER-sw-install' },
      { icon: '🏷️', title: 'License Assignment', desc: 'Assign or reassign a software license to a user or device.', sla: '2 hrs', url: 'https://app.rewst.io/forms/PLACEHOLDER-license' },
      { icon: '🗂️', title: 'Software Removal', desc: 'Request removal of unauthorized or unused software from managed devices.', sla: '4 hrs', url: 'https://app.rewst.io/forms/PLACEHOLDER-sw-remove' },
    ],
  },
  {
    key: 'cloud', title: 'Cloud & Microsoft 365', icon: '☁️', accent: '#38bdf8', iconBgVar: '#0d1f3d',
    forms: [
      { icon: '📬', title: 'Shared Mailbox Request', desc: 'Create a shared mailbox and assign delegate access to users.', sla: '2 hrs', url: 'https://app.rewst.io/forms/PLACEHOLDER-shared-mailbox' },
      { icon: '💬', title: 'Teams Site / Channel Setup', desc: 'Create a new Teams team or channel and configure member permissions.', sla: '2 hrs', url: 'https://app.rewst.io/forms/PLACEHOLDER-teams' },
      { icon: '📁', title: 'SharePoint Permissions', desc: 'Grant or revoke access to SharePoint sites, libraries, or folders.', sla: '2 hrs', url: 'https://app.rewst.io/forms/PLACEHOLDER-sharepoint' },
      { icon: '✉️', title: 'Email Alias / Dist. Group', desc: 'Add an email alias or create a new distribution group.', sla: '2 hrs', url: 'https://app.rewst.io/forms/PLACEHOLDER-email-alias' },
    ],
  },
  {
    key: 'network', title: 'Network', icon: '🌐', accent: '#86efac', iconBgVar: '#0d2d1a',
    forms: [
      { icon: '🔐', title: 'VPN Access Request', desc: 'Provision VPN credentials and configure tunnel access for a user.', sla: '4 hrs', url: 'https://app.rewst.io/forms/PLACEHOLDER-vpn' },
      { icon: '📶', title: 'Wi-Fi / SSID Change', desc: 'Request a new SSID, password rotation, or VLAN assignment.', sla: '4 hrs', url: 'https://app.rewst.io/forms/PLACEHOLDER-wifi' },
      { icon: '🌐', title: 'DNS Record Change', desc: 'Add, modify, or delete an internal or external DNS record.', sla: '4 hrs', url: 'https://app.rewst.io/forms/PLACEHOLDER-dns' },
    ],
  },
];

const MOCK_TICKETS = [
  { id: '#1042', subject: 'Outlook not syncing on laptop', requester: 'J. Martinez', priority: 'High', priorityColor: 'yellow', status: 'In Progress', statusColor: 'blue', assignee: 'A. Chen', created: 'Jul 28', sla: '4h left', slaColor: '#34d399' },
  { id: '#1041', subject: 'VPN connection keeps dropping', requester: 'T. Williams', priority: 'Critical', priorityColor: 'red', status: 'Open', statusColor: 'red', assignee: 'Unassigned', created: 'Jul 28', sla: 'Breached', slaColor: '#ef4444' },
  { id: '#1040', subject: 'New employee onboarding — M365', requester: 'HR Dept.', priority: 'Low', priorityColor: 'gray', status: 'In Progress', statusColor: 'blue', assignee: 'B. Singh', created: 'Jul 27', sla: '1d left', slaColor: '#34d399' },
  { id: '#1039', subject: 'Printer not detected after update', requester: 'K. Johnson', priority: 'Medium', priorityColor: 'yellow', status: 'Open', statusColor: 'yellow', assignee: 'A. Chen', created: 'Jul 27', sla: '2h left', slaColor: '#fbbf24' },
  { id: '#1038', subject: 'Password reset request', requester: 'D. Patel', priority: 'Low', priorityColor: 'gray', status: 'Resolved', statusColor: 'green', assignee: 'B. Singh', created: 'Jul 26', sla: '—', slaColor: '#64748b' },
  { id: '#1037', subject: 'SharePoint permissions error', requester: 'L. Thompson', priority: 'High', priorityColor: 'yellow', status: 'Resolved', statusColor: 'green', assignee: 'A. Chen', created: 'Jul 26', sla: '—', slaColor: '#64748b' },
];

const MOCK_USERS = [
  { name: 'J. Martinez', initials: 'JM', email: 'j.martinez@acme.com', department: 'Operations', source: 'both', license: 'M365 Business Premium', licenseColor: 'blue', mfa: 'Enabled', mfaColor: 'green', status: 'Active', statusColor: 'green', lastSignIn: 'Just now' },
  { name: 'T. Williams', initials: 'TW', email: 't.williams@acme.com', department: 'Finance', source: 'both', license: 'M365 Business Premium', licenseColor: 'blue', mfa: 'Disabled', mfaColor: 'red', status: 'Sync Issue', statusColor: 'yellow', lastSignIn: '3 days ago' },
  { name: 'K. Johnson', initials: 'KJ', email: 'k.johnson@acme.com', department: 'HR', source: 'both', license: 'M365 Business Standard', licenseColor: 'blue', mfa: 'Enabled', mfaColor: 'green', status: 'Active', statusColor: 'green', lastSignIn: '1 hr ago' },
  { name: 'D. Patel', initials: 'DP', email: 'd.patel@acme.com', department: 'IT', source: 'm365', license: 'M365 E3', licenseColor: 'purple', mfa: 'Enabled', mfaColor: 'green', status: 'Active', statusColor: 'green', lastSignIn: '5 min ago' },
  { name: 'L. Thompson', initials: 'LT', email: 'l.thompson@acme.com', department: 'Operations', source: 'cw', license: 'Unlicensed', licenseColor: 'gray', mfa: 'N/A', mfaColor: 'gray', status: 'Sync Issue', statusColor: 'yellow', lastSignIn: '—' },
  { name: 'R. Kumar', initials: 'RK', email: 'r.kumar@acme.com', department: 'Finance', source: 'both', license: 'M365 Business Premium', licenseColor: 'blue', mfa: 'Enabled', mfaColor: 'green', status: 'Disabled', statusColor: 'gray', lastSignIn: '30 days ago' },
];

const MOCK_ASSETS = [
  { name: 'SRV-DC-01', os: 'Windows Server 2022', user: '—', ip: '192.168.1.5', status: 'Online', statusColor: 'green', lastSeen: 'Just now', patch: 'Current', patchColor: 'green', category: 'servers', subcategory: 'windows-server' },
  { name: 'SRV-FILE-02', os: 'Windows Server 2019', user: '—', ip: '192.168.1.6', status: 'Online', statusColor: 'green', lastSeen: '2 min ago', patch: '1 Missing', patchColor: 'yellow', category: 'servers', subcategory: 'windows-server' },
  { name: 'SRV-LNX-01', os: 'Ubuntu 22.04 LTS', user: '—', ip: '192.168.1.7', status: 'Online', statusColor: 'green', lastSeen: '1 min ago', patch: 'Current', patchColor: 'green', category: 'servers', subcategory: 'linux' },
  { name: 'WS-JMART-01', os: 'Windows 11 Pro', user: 'J. Martinez', ip: '192.168.1.45', status: 'Online', statusColor: 'green', lastSeen: 'Just now', patch: 'Current', patchColor: 'green', category: 'workstations', subcategory: 'win11' },
  { name: 'WS-TWILL-02', os: 'Windows 11 Pro', user: 'T. Williams', ip: '192.168.1.62', status: 'Offline', statusColor: 'red', lastSeen: '2 days ago', patch: '1 Missing', patchColor: 'yellow', category: 'workstations', subcategory: 'win11' },
  { name: 'WS-KJOHN-03', os: 'Windows 11 Home', user: 'K. Johnson', ip: '192.168.1.88', status: 'Online', statusColor: 'green', lastSeen: '1 min ago', patch: '3 Missing', patchColor: 'red', category: 'workstations', subcategory: 'win11' },
  { name: 'MAC-DPATE-04', os: 'macOS Sonoma', user: 'D. Patel', ip: '192.168.1.91', status: 'Online', statusColor: 'green', lastSeen: '5 min ago', patch: 'Current', patchColor: 'green', category: 'workstations', subcategory: 'macos' },
  { name: 'WS-LTHO-05', os: 'Windows 10 Pro', user: 'L. Thompson', ip: '192.168.1.44', status: 'Warning', statusColor: 'yellow', lastSeen: '30 min ago', patch: '2 Missing', patchColor: 'yellow', category: 'workstations', subcategory: 'win11' },
];

const MOCK_BITLOCKER = [
  { device: 'WS-JMART-01', user: 'J. Martinez', os: 'Win 11 Pro', encStatus: 'Encrypted', encDot: 'enc', keyStatus: 'Escrowed', keyColor: 'green', tpm: 'Present', tpmColor: 'green', lastChecked: 'Just now' },
  { device: 'WS-TWILL-02', user: 'T. Williams', os: 'Win 11 Pro', encStatus: 'Not Encrypted', encDot: 'off', keyStatus: 'N/A', keyColor: 'gray', tpm: 'Present', tpmColor: 'green', lastChecked: '2 days ago' },
  { device: 'WS-KJOHN-03', user: 'K. Johnson', os: 'Win 11 Home', encStatus: 'Pending', encDot: 'warn', keyStatus: 'Pending', keyColor: 'yellow', tpm: 'Present', tpmColor: 'green', lastChecked: '1 min ago' },
  { device: 'MAC-DPATE-04', user: 'D. Patel', os: 'macOS Sonoma', encStatus: 'FileVault On', encDot: 'enc', keyStatus: 'Escrowed', keyColor: 'green', tpm: 'N/A', tpmColor: 'gray', lastChecked: '5 min ago' },
  { device: 'WS-LTHO-05', user: 'L. Thompson', os: 'Win 10 Pro', encStatus: 'Not Encrypted', encDot: 'off', keyStatus: 'Missing', keyColor: 'red', tpm: 'Not Found', tpmColor: 'red', lastChecked: '30 min ago' },
  { device: 'WS-RKUMA-06', user: 'R. Kumar', os: 'Win 11 Pro', encStatus: 'Encrypted', encDot: 'enc', keyStatus: 'Missing', keyColor: 'red', tpm: 'Present', tpmColor: 'green', lastChecked: '10 min ago' },
];

const MOCK_HUNTRESS_AGENTS = [
  { hostname: 'WS-JMART-01', os: 'Win 11', version: '0.13.40', status: 'Protected', statusColor: 'green', lastCheckin: 'Just now', incidents: 0 },
  { hostname: 'WS-TWILL-02', os: 'Win 11', version: '0.13.40', status: 'Incident', statusColor: 'red', lastCheckin: '2 hrs ago', incidents: 1 },
  { hostname: 'WS-KJOHN-03', os: 'Win 11', version: '0.13.35', status: 'Warning', statusColor: 'yellow', lastCheckin: '30 min ago', incidents: 1 },
  { hostname: 'MAC-DPATE-04', os: 'macOS', version: '0.13.40', status: 'Protected', statusColor: 'green', lastCheckin: '5 min ago', incidents: 0 },
  { hostname: 'SRV-DC-01', os: 'Win Server 2022', version: '0.13.38', status: 'Update Avail.', statusColor: 'yellow', lastCheckin: '1 min ago', incidents: 0 },
];

const HUNTRESS_ALERTS = [
  { emoji: '🔴', title: 'Ransomware Canary Triggered', meta: 'WS-TWILL-02 · Jul 28, 09:14 AM', badge: 'Critical', badgeColor: 'red', border: '#ef4444', actions: ['View Report', 'Isolate Host'] },
  { emoji: '🟡', title: 'Suspicious Process Execution', meta: 'WS-KJOHN-03 · Jul 28, 07:52 AM', badge: 'High', badgeColor: 'yellow', border: '#f59e0b', actions: ['Investigate', 'Dismiss'] },
  { emoji: '🔵', title: 'Footholds Detected', meta: '3 hosts · Jul 27, 11:00 PM', badge: 'Info', badgeColor: 'blue', border: '#60a5fa', actions: ['View Details'] },
  { emoji: '✅', title: 'Malware Remediated', meta: 'MAC-DPATE-04 · Jul 27, 03:30 PM', badge: 'Resolved', badgeColor: 'green', border: '#34d399', actions: [] },
];

const MOCK_NETWORK = [
  { name: 'FW-CORE-01', type: 'Firewall', ip: '192.168.1.1', manufacturer: 'Fortinet', firmware: '7.4.1 — Current', firmwareColor: 'green', status: 'Online', statusColor: 'green', lastSeen: 'Just now' },
  { name: 'SW-CORE-01', type: 'Switch', ip: '192.168.1.2', manufacturer: 'Cisco', firmware: '15.2 — Update Avail.', firmwareColor: 'yellow', status: 'Online', statusColor: 'green', lastSeen: '2 min ago' },
  { name: 'AP-FLOOR1-01', type: 'Access Point', ip: '192.168.1.10', manufacturer: 'Ubiquiti', firmware: '6.5.55 — Current', firmwareColor: 'green', status: 'Online', statusColor: 'green', lastSeen: '1 min ago' },
  { name: 'SW-FLOOR2-01', type: 'Switch', ip: '192.168.1.3', manufacturer: 'Cisco', firmware: '15.0 — Update Avail.', firmwareColor: 'yellow', status: 'Offline', statusColor: 'red', lastSeen: '1 hr ago' },
];

const MOCK_INVOICES = [
  { id: 'INV-2025-008', desc: 'Managed Services — August 2025', issued: 'Jul 28', due: 'Aug 1', amount: '$5,820.00', amountColor: '#e2e8f0', status: 'Unpaid', statusColor: 'yellow', action: 'Pay', actionCls: 'ops-btn-primary ops-btn-sm' },
  { id: 'INV-2025-007', desc: 'Managed Services — July 2025', issued: 'Jun 28', due: 'Jul 1', amount: '$3,240.00', amountColor: '#ef4444', status: 'Overdue', statusColor: 'red', action: 'Pay Now', actionCls: 'ops-btn-outline ops-btn-sm' },
  { id: 'INV-2025-006', desc: 'Managed Services — June 2025', issued: 'May 28', due: 'Jun 1', amount: '$5,620.00', amountColor: '#94a3b8', status: 'Paid', statusColor: 'green', action: 'PDF', actionCls: 'ops-btn-outline ops-btn-sm' },
  { id: 'INV-2025-005', desc: 'Managed Services — May 2025', issued: 'Apr 28', due: 'May 1', amount: '$5,620.00', amountColor: '#94a3b8', status: 'Paid', statusColor: 'green', action: 'PDF', actionCls: 'ops-btn-outline ops-btn-sm' },
  { id: 'INV-2025-004', desc: 'Project: Server Migration', issued: 'Mar 15', due: 'Mar 30', amount: '$4,200.00', amountColor: '#94a3b8', status: 'Paid', statusColor: 'green', action: 'PDF', actionCls: 'ops-btn-outline ops-btn-sm' },
];

const REPORT_CARDS = [
  { icon: '🎫', title: 'Ticket Summary', desc: 'Open, closed, SLA compliance, and avg. resolution time by technician and category.', accent: '#14b8a6', lastRun: 'Jul 28, 2025', chart: [40, 65, 55, 80, 70, 90, 60] },
  { icon: '👥', title: 'User Activity Report', desc: 'M365 sign-ins, MFA status, inactive accounts, and license utilization across all users.', accent: '#60a5fa', lastRun: 'Jul 27, 2025', chart: [70, 85, 60, 75, 90, 50, 80] },
  { icon: '🛡️', title: 'Security & Huntress Report', desc: 'Incidents detected, remediated, and outstanding. Agent coverage and threat trends.', accent: '#f87171', lastRun: 'Jul 28, 2025', chart: [30, 50, 20, 60, 40, 70, 35], danger: true },
  { icon: '🔒', title: 'BitLocker Compliance Report', desc: 'Encryption status, missing recovery keys, and non-compliant devices across the fleet.', accent: '#a78bfa', lastRun: 'Jul 28, 2025', progress: { label: 'Encrypted', value: '84 / 97', pct: 86 } },
  { icon: '🖥️', title: 'Asset & Patch Report', desc: 'Device inventory, OS versions, patch compliance, and offline asset summary.', accent: '#fbbf24', lastRun: 'Jul 26, 2025', chart: [50, 30, 70, 45, 60, 35, 55], warn: true },
  { icon: '🧾', title: 'Billing & Invoice Report', desc: 'Monthly spend trends, outstanding balances, and year-over-year cost comparison.', accent: '#34d399', lastRun: 'Jul 28, 2025', chart: [55, 60, 65, 70, 68, 75, 80] },
];

const MOCK_REPORT_RUNS = [
  { name: 'Ticket Summary', runBy: 'A. Chen', date: 'Jul 28, 2025', period: 'Last 30 days', status: 'Complete', statusColor: 'green' },
  { name: 'Security & Huntress Report', runBy: 'B. Singh', date: 'Jul 28, 2025', period: 'Last 30 days', status: 'Complete', statusColor: 'green' },
  { name: 'BitLocker Compliance', runBy: 'A. Chen', date: 'Jul 28, 2025', period: 'Current', status: 'Complete', statusColor: 'green' },
  { name: 'User Activity Report', runBy: 'B. Singh', date: 'Jul 27, 2025', period: 'Last 7 days', status: 'Complete', statusColor: 'green' },
  { name: 'Asset & Patch Report', runBy: 'A. Chen', date: 'Jul 26, 2025', period: 'Last 30 days', status: 'Pending', statusColor: 'yellow' },
];

// ─────────────────────────────────────────────────────────
//  PAGE: SERVICE CATALOG
// ─────────────────────────────────────────────────────────
registerPage('catalog', async function (container) {
  const wrap = document.createElement('div');

  const filterBar = document.createElement('div');
  filterBar.className = 'ops-filter-bar';
  filterBar.innerHTML = `
    <input class="ops-search-input" id="ops-catalog-search" type="text" placeholder="🔍  Search forms…">
    <select class="ops-filter-select" id="ops-catalog-category">
      <option value="all">All Categories</option>
      ${CATALOG_SECTIONS.map(s => `<option value="${s.key}">${opsEsc(s.title)}</option>`).join('')}
    </select>
  `;
  wrap.appendChild(filterBar);

  const sectionsEl = document.createElement('div');
  CATALOG_SECTIONS.forEach(section => {
    const sectionEl = document.createElement('div');
    sectionEl.className = 'ops-catalog-section';
    sectionEl.dataset.category = section.key;

    const header = document.createElement('div');
    header.className = 'ops-catalog-section-header';
    header.innerHTML = `<div class="ops-catalog-section-icon" style="background:${section.iconBgVar};">${section.icon}</div>` +
      `<span class="ops-catalog-section-title">${opsEsc(section.title)}</span>` +
      `<span class="ops-catalog-section-count">${section.forms.length} forms</span>`;
    sectionEl.appendChild(header);

    const grid = document.createElement('div');
    grid.className = 'ops-form-card-grid';
    section.forms.forEach(f => {
      const card = document.createElement('a');
      card.className = 'ops-form-card';
      card.href = f.url;
      card.target = '_blank';
      card.rel = 'noopener';
      card.style.setProperty('--card-accent', section.accent);
      card.style.setProperty('--card-icon-bg', section.iconBgVar);
      card.innerHTML = `
        <div class="ops-form-card-top"><div class="ops-form-card-icon">${f.icon}</div><span class="ops-placeholder-tag">🔗 placeholder</span></div>
        <div class="ops-form-card-title">${opsEsc(f.title)}</div>
        <div class="ops-form-card-desc">${opsEsc(f.desc)}</div>
        <div class="ops-form-card-footer"><span class="ops-form-card-sla">⏱ SLA: ${opsEsc(f.sla)}</span><span class="ops-form-card-btn">Open Form</span></div>
      `;
      grid.appendChild(card);
    });
    sectionEl.appendChild(grid);
    sectionsEl.appendChild(sectionEl);
  });
  wrap.appendChild(sectionsEl);
  container.appendChild(wrap);

  document.getElementById('ops-catalog-search').addEventListener('input', (e) => {
    const q = e.target.value.toLowerCase();
    sectionsEl.querySelectorAll('.ops-form-card').forEach(card => {
      card.style.display = card.textContent.toLowerCase().includes(q) ? 'flex' : 'none';
    });
  });
  document.getElementById('ops-catalog-category').addEventListener('change', (e) => {
    const val = e.target.value;
    sectionsEl.querySelectorAll('.ops-catalog-section').forEach(s => {
      s.style.display = (val === 'all' || s.dataset.category === val) ? 'block' : 'none';
    });
  });
});

// ─────────────────────────────────────────────────────────
//  PAGE: TICKETS
// ─────────────────────────────────────────────────────────
registerPage('tickets', async function (container) {
  // PHASE 2: replace MOCK_TICKETS with rewst.runWorkflowSmart('GET_TICKETS')
  const tickets = MOCK_TICKETS;

  const open = tickets.filter(t => t.status === 'Open').length;
  const inProgress = tickets.filter(t => t.status === 'In Progress').length;
  const breaching = tickets.filter(t => t.slaColor === '#ef4444' || t.slaColor === '#fbbf24').length;

  container.appendChild(opsStatsRow([
    { label: 'Open', value: String(open), sub: `${breaching} breaching SLA`, accent: 'warn' },
    { label: 'In Progress', value: String(inProgress), sub: 'Avg. age: 2.3 days', accent: 'accent' },
    { label: 'Resolved This Week', value: '31', sub: '↑ 12% vs last week' },
    { label: 'CSAT Score', value: '4.8', sub: 'Based on 22 ratings', accent: 'accent' },
  ]));

  const table = RewstDOM.createTable(tickets, {
    columns: ['id', 'subject', 'requester', 'priority', 'status', 'assignee', 'created', 'sla'],
    headers: { id: 'Ticket #', subject: 'Subject', requester: 'Requester', priority: 'Priority', status: 'Status', assignee: 'Assignee', created: 'Created', sla: 'SLA' },
    transforms: {
      priority: (val, row) => opsBadge(val, row.priorityColor),
      status: (val, row) => opsBadge(val, row.statusColor),
      sla: (val, row) => `<span style="color:${row.slaColor};font-weight:500;">${opsEsc(val)}</span>`,
    },
    filters: { priority: { type: 'dropdown' }, status: { type: 'dropdown' }, assignee: { type: 'dropdown' } },
    sortKeys: {
      priority: { Low: 1, Medium: 2, High: 3, Critical: 4 },
      status: { Resolved: 1, Closed: 2, 'In Progress': 3, Open: 4 },
    },
    defaultSort: { column: 'id', direction: 'desc' },
    pagination: 10,
  });

  container.appendChild(opsTableCard(table, 'All Tickets', opsActionBtn('Export ↓') + opsActionBtn('＋ New Ticket', 'ops-btn-primary')));
  opsWirePlaceholderActions(container);
});

// ─────────────────────────────────────────────────────────
//  PAGE: USERS
// ─────────────────────────────────────────────────────────
function opsSourcePill(source) {
  if (source === 'both') return `<span class="ops-source-pill ops-source-both">⬡ M365 + CW</span>`;
  if (source === 'm365') return `<span class="ops-source-pill ops-source-m365">☁ M365 Only</span>`;
  return `<span class="ops-source-pill ops-source-cw">⚙ CW Only</span>`;
}

registerPage('users', async function (container) {
  // PHASE 2: replace MOCK_USERS with rewst.runWorkflowSmart('GET_M365_AND_CW_USERS')
  const users = MOCK_USERS;
  const licensed = users.filter(u => u.license !== 'Unlicensed').length;
  const cwContacts = users.filter(u => u.source === 'both' || u.source === 'cw').length;
  const syncIssues = users.filter(u => u.status === 'Sync Issue').length;

  container.appendChild(opsStatsRow([
    { label: 'Total Users', value: String(users.length), sub: 'Across both sources' },
    { label: 'M365 Licensed', value: String(licensed), sub: `${users.length - licensed} unlicensed`, accent: 'accent' },
    { label: 'CW PSA Contacts', value: String(cwContacts), sub: '3 not in M365', accent: 'blue' },
    { label: 'Sync Issues', value: String(syncIssues), sub: 'Mismatched records', accent: 'warn' },
  ]));

  const syncBar = document.createElement('div');
  syncBar.className = 'ops-card';
  syncBar.style.cssText = 'margin-bottom:20px;display:flex;align-items:center;justify-content:space-between;';
  syncBar.innerHTML = `
    <div style="display:flex;align-items:center;gap:10px;">
      <span style="width:8px;height:8px;background:#34d399;border-radius:50%;display:inline-block;"></span>
      <span style="font-size:12px;color:var(--ops-text-secondary);">Last synced: <strong style="color:var(--ops-text-primary);">2 minutes ago</strong> — Microsoft 365 &amp; ConnectWise PSA</span>
    </div>
    ${opsActionBtn('⟳ Sync Now', 'ops-btn-outline ops-btn-sm')}
  `;
  container.appendChild(syncBar);

  const table = RewstDOM.createTable(users, {
    columns: ['name', 'email', 'department', 'source', 'license', 'mfa', 'status', 'lastSignIn'],
    headers: { name: 'User', email: 'Email', department: 'Department', source: 'Source', license: 'M365 License', mfa: 'MFA', status: 'Status', lastSignIn: 'Last Sign-in' },
    transforms: {
      name: (val, row) => `<div class="ops-user-cell"><div class="ops-user-avatar">${opsEsc(row.initials)}</div><span style="color:var(--ops-text-primary);font-weight:500;">${opsEsc(val)}</span></div>`,
      source: (val) => opsSourcePill(val),
      license: (val, row) => opsBadge(val, row.licenseColor),
      mfa: (val, row) => opsBadge(val, row.mfaColor),
      status: (val, row) => opsBadge(val, row.statusColor),
    },
    filters: { department: { type: 'dropdown' }, source: { type: 'dropdown' }, status: { type: 'dropdown' } },
    defaultSort: { column: 'name', direction: 'asc' },
    pagination: 10,
  });

  container.appendChild(opsTableCard(table, `All Users (${users.length})`, opsActionBtn('Export ↓') + opsActionBtn('＋ New User', 'ops-btn-primary')));
  opsWirePlaceholderActions(container);
});

// ─────────────────────────────────────────────────────────
//  PAGE: ASSETS (Devices / BitLocker / Huntress / Network sub-tabs)
// ─────────────────────────────────────────────────────────
registerPage('assets', async function (container) {
  // PHASE 2: replace each MOCK_* array below with the matching RMM/
  // Huntress/network-discovery workflow call.
  const servers = MOCK_ASSETS.filter(a => a.category === 'servers').length;
  const workstations = MOCK_ASSETS.filter(a => a.category === 'workstations').length;
  const offline = MOCK_ASSETS.filter(a => a.status === 'Offline').length;
  const bitlockerGaps = MOCK_BITLOCKER.filter(b => b.encDot === 'off').length;

  container.appendChild(opsStatsRow([
    { label: 'Total Assets', value: String(MOCK_ASSETS.length + MOCK_NETWORK.length), sub: 'Across all categories' },
    { label: 'Servers', value: String(servers), sub: 'All monitored', accent: 'accent' },
    { label: 'Workstations', value: String(workstations), sub: `${offline} offline` },
    { label: 'BitLocker Gaps', value: String(bitlockerGaps), sub: 'Not encrypted', accent: 'danger' },
  ]));

  const tabBar = document.createElement('div');
  tabBar.className = 'ops-tab-bar';
  tabBar.innerHTML = `
    <button class="ops-tab-btn active" data-tab="devices">🖥️ Devices</button>
    <button class="ops-tab-btn" data-tab="bitlocker">🔒 BitLocker</button>
    <button class="ops-tab-btn" data-tab="huntress">🛡️ Huntress</button>
    <button class="ops-tab-btn" data-tab="network">🌐 Network</button>
  `;
  container.appendChild(tabBar);

  const panelHost = document.createElement('div');
  container.appendChild(panelHost);
  opsWirePlaceholderActions(container);

  function renderDevicesTab() {
    panelHost.innerHTML = '';
    const layout = document.createElement('div');
    layout.className = 'ops-config-layout';

    const tree = document.createElement('div');
    tree.className = 'ops-config-tree';
    const treeItems = [
      { label: '📁 All Assets', count: MOCK_ASSETS.length, cat: 'all' },
      { label: '🖥️ Servers', count: servers, cat: 'servers' },
      { label: '└ Windows Server', cat: 'servers', sub: 'windows-server', child: true },
      { label: '└ Linux', cat: 'servers', sub: 'linux', child: true },
      { label: '💻 Workstations', count: workstations, cat: 'workstations' },
      { label: '└ Windows 11', cat: 'workstations', sub: 'win11', child: true },
      { label: '└ macOS', cat: 'workstations', sub: 'macos', child: true },
      { label: '🌐 Network', count: MOCK_NETWORK.length, isNetworkLink: true },
      { label: '📱 Mobile', count: 0, isMobile: true },
    ];
    tree.innerHTML = `<div style="font-size:11px;color:var(--ops-text-faint);padding:6px 10px 10px;text-transform:uppercase;letter-spacing:.06em;">Categories</div>` +
      treeItems.map((t, i) => `<div class="ops-tree-item${t.child ? ' ops-tree-child' : ''}${t.cat === 'workstations' && !t.child ? ' active' : ''}" data-idx="${i}" style="${t.child ? 'font-size:12px;' : ''}">${t.label}<span style="margin-left:auto;font-size:11px;color:var(--ops-text-faint);">${t.count != null ? t.count : ''}</span></div>`).join('');
    layout.appendChild(tree);

    const right = document.createElement('div');
    layout.appendChild(right);
    panelHost.appendChild(layout);

    function renderDeviceTable(cat, sub, label) {
      right.innerHTML = '';
      const filtered = cat === 'all' ? MOCK_ASSETS : MOCK_ASSETS.filter(a => a.category === cat && (!sub || a.subcategory === sub));
      const table = RewstDOM.createTable(filtered.length ? filtered : [{ name: '—', os: '—', user: '—', ip: '—', status: '—', statusColor: 'gray', lastSeen: '—', patch: '—', patchColor: 'gray' }], {
        columns: ['name', 'os', 'user', 'ip', 'status', 'lastSeen', 'patch'],
        headers: { name: 'Device Name', os: 'OS', user: 'Assigned User', ip: 'IP Address', status: 'Status', lastSeen: 'Last Seen', patch: 'Patch Level' },
        transforms: {
          status: (val, row) => opsBadge(val, row.statusColor),
          patch: (val, row) => opsBadge(val, row.patchColor),
        },
        filters: { status: { type: 'dropdown' } },
        pagination: 10,
      });
      right.appendChild(opsTableCard(table, `${label} (${filtered.length})`, opsActionBtn('Export ↓')));
    }
    renderDeviceTable('workstations', null, 'Workstations');

    tree.querySelectorAll('.ops-tree-item').forEach(el => {
      el.addEventListener('click', () => {
        const t = treeItems[Number(el.dataset.idx)];
        if (t.isNetworkLink) { switchTab('network'); return; }
        if (t.isMobile) { RewstDOM.showInfo('No mobile devices under management yet.'); return; }
        tree.querySelectorAll('.ops-tree-item').forEach(x => x.classList.remove('active'));
        el.classList.add('active');
        const label = t.label.replace('└ ', '').replace(/^[^\s]+\s/, '');
        renderDeviceTable(t.cat, t.sub, t.cat === 'all' ? 'All Assets' : (t.child ? label : (t.cat === 'servers' ? 'Servers' : 'Workstations')));
      });
    });
  }

  function renderBitlockerTab() {
    panelHost.innerHTML = '';
    const encrypted = MOCK_BITLOCKER.filter(b => b.encDot === 'enc').length;
    const notEncrypted = MOCK_BITLOCKER.filter(b => b.encDot === 'off').length;
    const escrowed = MOCK_BITLOCKER.filter(b => b.keyColor === 'green').length;
    const pct = Math.round((encrypted / MOCK_BITLOCKER.length) * 100);

    panelHost.appendChild(opsStatsRow([
      { label: 'Total Devices', value: String(MOCK_BITLOCKER.length) },
      { label: 'Encrypted', value: String(encrypted), sub: `${pct}% compliant`, accent: 'accent' },
      { label: 'Not Encrypted', value: String(notEncrypted), sub: 'Action required', accent: 'danger' },
      { label: 'Key Escrowed', value: String(escrowed), sub: `${MOCK_BITLOCKER.length - escrowed} keys missing`, accent: 'accent' },
    ]));

    const complianceBar = document.createElement('div');
    complianceBar.className = 'ops-card';
    complianceBar.style.marginBottom = '20px';
    complianceBar.innerHTML = `
      <div style="display:flex;justify-content:space-between;margin-bottom:8px;">
        <span style="font-size:12px;color:var(--ops-text-secondary);">Encryption Compliance</span>
        <span style="font-size:12px;font-weight:700;color:#34d399;">${pct}%</span>
      </div>
      <div style="background:var(--ops-border);border-radius:4px;height:8px;overflow:hidden;">
        <div style="width:${pct}%;height:100%;background:linear-gradient(90deg,#14b8a6,#34d399);border-radius:4px;"></div>
      </div>
      <div style="display:flex;gap:20px;margin-top:10px;">
        <span style="font-size:11px;color:var(--ops-text-muted);">🟢 Encrypted: ${encrypted}</span>
        <span style="font-size:11px;color:var(--ops-text-muted);">🔴 Not encrypted: ${notEncrypted}</span>
      </div>
    `;
    panelHost.appendChild(complianceBar);

    const table = RewstDOM.createTable(MOCK_BITLOCKER, {
      columns: ['device', 'user', 'os', 'encStatus', 'keyStatus', 'tpm', 'lastChecked'],
      headers: { device: 'Device Name', user: 'Assigned User', os: 'OS', encStatus: 'Encryption Status', keyStatus: 'Recovery Key', tpm: 'TPM', lastChecked: 'Last Checked' },
      transforms: {
        encStatus: (val, row) => `<div class="ops-bitlocker-status"><span class="ops-bl-dot ops-bl-${row.encDot}"></span>${opsEsc(val)}</div>`,
        keyStatus: (val, row) => opsBadge(val, row.keyColor),
        tpm: (val, row) => opsBadge(val, row.tpmColor),
      },
      filters: { encStatus: { type: 'dropdown' } },
      pagination: 10,
    });
    panelHost.appendChild(opsTableCard(table, 'BitLocker Status — All Devices', opsActionBtn('⚡ Enforce Encryption', 'ops-btn-primary') + opsActionBtn('Export ↓')));
  }

  function renderHuntressTab() {
    panelHost.innerHTML = '';
    const protectedCount = MOCK_HUNTRESS_AGENTS.filter(a => a.status === 'Protected').length;
    const activeIncidents = MOCK_HUNTRESS_AGENTS.reduce((s, a) => s + a.incidents, 0);
    const outdated = MOCK_HUNTRESS_AGENTS.filter(a => a.status === 'Update Avail.').length;

    panelHost.appendChild(opsStatsRow([
      { label: 'Protected Endpoints', value: '214', sub: '↑ 6 this month', accent: 'accent' },
      { label: 'Active Incidents', value: String(activeIncidents + 2), sub: '2 require action', accent: 'danger' },
      { label: 'Threats Resolved', value: '47', sub: 'Last 30 days' },
      { label: 'Agents Outdated', value: String(outdated + 7), sub: 'Update available', accent: 'warn' },
    ]));

    const alertGrid = document.createElement('div');
    alertGrid.style.cssText = 'display:grid;grid-template-columns:repeat(2,1fr);gap:14px;margin-bottom:20px;';
    HUNTRESS_ALERTS.forEach(a => {
      const card = document.createElement('div');
      card.className = 'ops-card';
      card.style.borderLeft = `3px solid ${a.border}`;
      card.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:flex-start;">
          <div><div style="font-size:13px;font-weight:600;color:var(--ops-text-primary);margin-bottom:4px;">${a.emoji} ${opsEsc(a.title)}</div><div style="font-size:12px;color:var(--ops-text-muted);">${opsEsc(a.meta)}</div></div>
          ${opsBadge(a.badge, a.badgeColor)}
        </div>
        ${a.actions.length ? `<div style="margin-top:12px;display:flex;gap:8px;">${a.actions.map((act, i) => opsActionBtn(act, i === 0 ? 'ops-btn-primary' : 'ops-btn-outline')).join('')}</div>` : ''}
      `;
      alertGrid.appendChild(card);
    });
    panelHost.appendChild(alertGrid);

    const table = RewstDOM.createTable(MOCK_HUNTRESS_AGENTS, {
      columns: ['hostname', 'os', 'version', 'status', 'lastCheckin', 'incidents'],
      headers: { hostname: 'Hostname', os: 'OS', version: 'Agent Version', status: 'Status', lastCheckin: 'Last Check-in', incidents: 'Incidents' },
      transforms: {
        status: (val, row) => opsBadge(val, row.statusColor),
        incidents: (val) => Number(val) > 0 ? `<span style="color:#ef4444;font-weight:600;">${val}</span>` : String(val),
      },
      filters: { status: { type: 'dropdown' } },
      pagination: 10,
    });
    panelHost.appendChild(opsTableCard(table, 'Protected Agents', opsActionBtn('Deploy Agent') + opsActionBtn('Export ↓')));
  }

  function renderNetworkTab() {
    panelHost.innerHTML = '';
    const online = MOCK_NETWORK.filter(n => n.status === 'Online').length;
    const outdated = MOCK_NETWORK.filter(n => n.firmwareColor === 'yellow').length;

    panelHost.appendChild(opsStatsRow([
      { label: 'Network Devices', value: String(MOCK_NETWORK.length) },
      { label: 'Online', value: String(online), accent: 'accent' },
      { label: 'Firmware Outdated', value: String(outdated), sub: 'Update available', accent: 'warn' },
      { label: 'Alerts', value: '1', accent: 'danger' },
    ]));

    const table = RewstDOM.createTable(MOCK_NETWORK, {
      columns: ['name', 'type', 'ip', 'manufacturer', 'firmware', 'status', 'lastSeen'],
      headers: { name: 'Device Name', type: 'Type', ip: 'IP Address', manufacturer: 'Manufacturer', firmware: 'Firmware', status: 'Status', lastSeen: 'Last Seen' },
      transforms: {
        firmware: (val, row) => opsBadge(val, row.firmwareColor),
        status: (val, row) => opsBadge(val, row.statusColor),
      },
      filters: { type: { type: 'dropdown' }, status: { type: 'dropdown' } },
      pagination: 10,
    });
    panelHost.appendChild(opsTableCard(table, `Network Devices (${MOCK_NETWORK.length})`, opsActionBtn('Export ↓')));
  }

  const TAB_RENDERERS = { devices: renderDevicesTab, bitlocker: renderBitlockerTab, huntress: renderHuntressTab, network: renderNetworkTab };

  function switchTab(name) {
    tabBar.querySelectorAll('.ops-tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
    TAB_RENDERERS[name]();
  }

  tabBar.querySelectorAll('.ops-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  switchTab('devices');
});

// ─────────────────────────────────────────────────────────
//  PAGE: INVOICES
// ─────────────────────────────────────────────────────────
registerPage('invoices', async function (container) {
  // PHASE 2: replace MOCK_INVOICES with rewst.runWorkflowSmart('GET_INVOICES')
  const invoices = MOCK_INVOICES;
  const outstanding = invoices.filter(i => i.status === 'Unpaid' || i.status === 'Overdue');
  const overdue = invoices.filter(i => i.status === 'Overdue');
  const paid = invoices.filter(i => i.status === 'Paid');
  const paidTotal = paid.reduce((s, i) => s + parseFloat(i.amount.replace(/[^0-9.]/g, '')), 0);

  const summary = document.createElement('div');
  summary.className = 'ops-invoice-summary';

  const statsCol = document.createElement('div');
  statsCol.style.cssText = 'display:grid;grid-template-columns:1fr 1fr 1fr;gap:14px;';
  [
    { label: 'Outstanding Balance', value: `$${overdue.length ? '3,240' : '0'}`, sub: `${overdue.length} invoices overdue`, accent: 'danger' },
    { label: 'Due This Month', value: '$5,820', sub: 'Due Aug 1, 2025', accent: 'warn' },
    { label: 'Paid YTD', value: `$${paidTotal.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`, sub: `${paid.length} invoices paid`, accent: 'accent' },
  ].forEach(c => statsCol.appendChild(opsStatCardEl(c)));
  summary.appendChild(statsCol);

  const nextInvoice = invoices.find(i => i.status === 'Unpaid') || invoices[0];
  const totalCard = document.createElement('div');
  totalCard.className = 'ops-inv-total-card';
  totalCard.innerHTML = `
    <div class="ops-inv-total-label">Next Invoice</div>
    <div class="ops-inv-total-amount">${opsEsc(nextInvoice.amount)}</div>
    <div class="ops-inv-due">⚠ Due: ${opsEsc(nextInvoice.due)}</div>
    <div style="margin-top:14px;display:flex;flex-direction:column;gap:8px;">
      ${opsActionBtn('💳 Pay Now', 'ops-btn-primary')}
      ${opsActionBtn('Download PDF', 'ops-btn-outline')}
    </div>
  `;
  summary.appendChild(totalCard);
  container.appendChild(summary);

  const table = RewstDOM.createTable(invoices, {
    columns: ['id', 'desc', 'issued', 'due', 'amount', 'status'],
    headers: { id: 'Invoice #', desc: 'Description', issued: 'Issue Date', due: 'Due Date', amount: 'Amount', status: 'Status' },
    transforms: {
      amount: (val, row) => `<span style="color:${row.amountColor};font-weight:600;">${opsEsc(val)}</span>`,
      status: (val, row) => opsBadge(val, row.statusColor),
    },
    filters: { status: { type: 'dropdown' } },
    pagination: 10,
  });
  container.appendChild(opsTableCard(table, 'Invoice History', opsActionBtn('Export ↓')));
  opsWirePlaceholderActions(container);
});

// ─────────────────────────────────────────────────────────
//  PAGE: REPORTS
// ─────────────────────────────────────────────────────────
registerPage('reports', async function (container) {
  const filterBar = document.createElement('div');
  filterBar.className = 'ops-filter-bar';
  filterBar.innerHTML = `
    <select class="ops-filter-select"><option>Last 30 Days</option><option>Last 7 Days</option><option>Last 90 Days</option><option>This Year</option><option>Custom Range</option></select>
    ${opsActionBtn('📅 Custom Range')}
    <div style="margin-left:auto;">${opsActionBtn('⬇ Export All Reports', 'ops-btn-primary')}</div>
  `;
  container.appendChild(filterBar);

  const grid = document.createElement('div');
  grid.className = 'ops-reports-grid';
  REPORT_CARDS.forEach(r => {
    const card = document.createElement('div');
    card.className = 'ops-report-card';
    card.style.setProperty('--card-accent', r.accent);
    let middle = '';
    if (r.chart) {
      middle = `<div class="ops-chart-bar-wrap" style="border-top:1px solid var(--ops-border);">` +
        r.chart.map(h => `<div class="ops-chart-bar${r.danger ? ' danger' : r.warn ? ' warn' : ''}" style="height:${h}%;${(!r.danger && !r.warn) ? `background:${r.accent};` : ''}"></div>`).join('') +
        `</div>`;
    } else if (r.progress) {
      middle = `<div style="margin:12px 0 8px;">
        <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--ops-text-muted);margin-bottom:6px;"><span>${opsEsc(r.progress.label)}</span><span style="color:#34d399;">${opsEsc(r.progress.value)}</span></div>
        <div style="background:var(--ops-border);border-radius:4px;height:6px;"><div style="width:${r.progress.pct}%;height:100%;background:${r.accent};border-radius:4px;"></div></div>
      </div>`;
    }
    card.innerHTML = `
      <div class="ops-report-card-icon">${r.icon}</div>
      <div class="ops-report-card-title">${opsEsc(r.title)}</div>
      <div class="ops-report-card-desc">${opsEsc(r.desc)}</div>
      ${middle}
      <div class="ops-report-card-meta">
        <span class="ops-report-card-last">Last run: ${opsEsc(r.lastRun)}</span>
        ${opsActionBtn('Run Report', 'ops-btn-primary ops-btn-sm')}
      </div>
    `;
    grid.appendChild(card);
  });
  container.appendChild(grid);

  const table = RewstDOM.createTable(MOCK_REPORT_RUNS, {
    columns: ['name', 'runBy', 'date', 'period', 'status'],
    headers: { name: 'Report Name', runBy: 'Run By', date: 'Date', period: 'Period', status: 'Status' },
    transforms: { status: (val, row) => opsBadge(val, row.statusColor) },
    filters: { status: { type: 'dropdown' } },
    pagination: 10,
  });
  container.appendChild(opsTableCard(table, 'Recent Report Runs', opsActionBtn('Export ↓')));
  opsWirePlaceholderActions(container);
});
