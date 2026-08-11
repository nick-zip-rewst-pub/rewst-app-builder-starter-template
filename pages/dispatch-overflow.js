// ============================================
// TRIAGE OVERFLOW — tickets that have aged unassigned or slipped past due
// without anyone on them, ranked against who currently has headroom.
// Answers "who helps" — the effective-resource-planning / floating-queue
// pain point, distinct from the Assignment Queue's "who should take this
// new ticket" framing (overflow is about tickets already falling behind).
// ============================================

const OVERFLOW_AGE_HOURS = 24; // unassigned longer than this counts as "aged"

function _overflowReason(ticket) {
  const overdue = daysOverdue(ticket.dueDateTime);
  const ageHours = ticket.createDateTime ? (Date.now() - new Date(ticket.createDateTime).getTime()) / (1000 * 60 * 60) : null;

  const reasons = [];
  if (overdue !== null && overdue > 0) reasons.push(`${Math.floor(overdue)}d past due`);
  if (!ticket.assignedResourceId && ageHours !== null && ageHours > OVERFLOW_AGE_HOURS) {
    reasons.push(`unassigned ${Math.floor(ageHours / 24)}d`);
  }
  return reasons;
}

function renderOverflowPage() {
  const container = document.getElementById('page-overflow');
  container.innerHTML = '';

  const technicians = DispatchState.technicians;
  const tickets = DispatchState.tickets;
  const open = _openTicketsFor(tickets);

  const flagged = open
    .map(t => ({ ticket: t, reasons: _overflowReason(t) }))
    .filter(x => x.reasons.length > 0);

  const summary = document.createElement('div');
  summary.className = 'mb-4 text-sm text-rewst-gray';
  summary.textContent = flagged.length === 0
    ? 'Nothing flagged — no tickets are overdue or stuck unassigned right now.'
    : `${flagged.length} ticket${flagged.length === 1 ? '' : 's'} need a second look.`;
  container.appendChild(summary);

  if (flagged.length === 0) return;

  // Headroom leaderboard — who to route overflow to right now.
  const activeTechs = technicians.filter(t => t.active !== false);
  const headroomList = activeTechs
    .map(t => ({ tech: t, headroom: capacityHeadroom(t, open) }))
    .sort((a, b) => b.headroom - a.headroom);

  const leaderboard = document.createElement('div');
  leaderboard.className = 'mb-6 flex flex-wrap gap-2';
  headroomList.forEach(({ tech, headroom }) => {
    const colorKey = headroom > 0 ? 'success' : 'error';
    leaderboard.innerHTML += `
      <div class="bg-white dark:bg-gray-800 rounded-md px-3 py-2 shadow-sm flex items-center gap-2">
        <span class="text-sm font-medium text-rewst-dark-gray">${_dEsc(tech.name)}</span>
        ${_dBadge(tech.tier, TIER_COLOR[tech.tier] || 'gray')}
        <span class="text-xs" style="color:${headroom > 0 ? DISPATCH_BADGE_HEX.success : DISPATCH_BADGE_HEX.error}">${headroom.toFixed(0)}h headroom</span>
      </div>
    `;
  });
  container.appendChild(leaderboard);

  const rows = flagged.map(({ ticket, reasons }) => {
    const suggested = suggestTechFor(ticket, technicians, open);
    return { ...ticket, _reason: reasons.join(', '), _suggestedId: suggested?.id || '', _suggestedName: suggested?.name || '—' };
  });

  const table = RewstDOM.createTable(rows, {
    title: null,
    columns: ['title', 'priority', 'companyName', '_reason', '_suggestedName'],
    headers: {
      title: 'Ticket', priority: 'Priority', companyName: 'Company',
      _reason: 'Why flagged', _suggestedName: 'Route to',
    },
    transforms: {
      priority: (val) => _dBadge(val, PRIORITY_COLOR[val] || 'gray'),
      companyName: (val) => val || '—',
      _reason: (val) => `<span class="text-xs" style="color:${DISPATCH_BADGE_HEX.error}">${_dEsc(val)}</span>`,
    },
    sortKeys: { priority: PRIORITY_SORT },
    defaultSort: { column: 'priority', direction: 'asc' },
    pagination: 25,
    searchable: true,
    sortable: true,
  });

  container.appendChild(table);
}
