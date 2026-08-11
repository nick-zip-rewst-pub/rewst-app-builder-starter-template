# Rewst App Builder Template

Barebones template for building single-page apps on the Rewst App Builder platform. Everything compiles into ONE HTML file that gets pasted into Rewst.

## Living Reference

This file is a reference, not a strict spec. Patterns described here are how things have been built in this codebase so far — not the only way to build them, and not gates a new feature has to pass through. When you add functionality that isn't documented here, extend this file in the same pass rather than overwriting prior sections. The "Modules built in this codebase" section at the bottom is where most of the accumulated knowledge lives — append new modules there as they're built.

Older sections higher up may describe template-era behavior that's since been changed or replaced. When in doubt about the *current* state, the lower sections (and the actual code) win.

## CRITICAL: How This Works

This is NOT a normal web app. There is no npm, no bundler, no dev server. The build is dead simple:

1. `dashboard-spa-main-template.html` has `{{ MARKER }}` placeholders
2. `build.js` reads each marker and replaces it with the file contents
3. Output: `dist/dashboard-spa-main-compiled.html` — a single self-contained HTML file
4. That file gets copy-pasted into Rewst App Builder's HTML component

**Always run `node build.js` after ANY change to see it in Rewst.**

## File Structure

```
dashboard-spa-main-template.html   # THE main file. HTML shell + all JS logic.
build.js                           # Build script. Maps markers to files.
dist/                              # Build output. This is what goes into Rewst.

src/                               # Core libraries — shared across all pages
  rewst-dom-builder.js             # RewstDOM: tables, metric cards, autocomplete, alerts, etc.
  zip-graphql-js-lib-v2-optimized.js  # RewstApp: GraphQL API wrapper for Rewst platform
  rewst-override-tailwind.css      # Rewst brand CSS theme layered on Tailwind

pages/                             # One JS file per sidebar page
  components.js                    # Kitchen Sink — shows all available components
  starter.js                       # Blank starter page — copy this for new pages
```

## How to Add a New Page

This is the most common task. Follow these steps EXACTLY:

### Step 1: Create the page file

Create `pages/mypage.js`:
```js
function renderMyPage() {
  const container = document.getElementById('page-mypage');
  container.innerHTML = '';

  // Build your page content here
  // Use RewstDOM components, create DOM elements, etc.
}
```

### Step 2: Update the HTML template

In `dashboard-spa-main-template.html`, make these 4 changes:

**A) Add sidebar nav item** (inside the `<div class="sub-nav ...">` block):
```html
<a href="#" class="sidebar-item flex items-center gap-3 px-3 py-2 rounded text-sm text-rewst-dark-gray" data-page="mypage">
  <span class="material-icons text-lg">your_icon</span>
  <span class="nav-text">My Page</span>
</a>
```

**B) Add page container** (inside `<div class="px-8 pb-8 pt-6">`):
```html
<div id="page-mypage" class="page-content" style="display: none;">
  <!-- Rendered by mypage.js -->
</div>
```

**C) Add marker** (in the script section, near the other page markers):
```
{{ PAGE_MYPAGE }}
```

**D) Register in pages config** (in the JS `pages` object):
```js
mypage: {
  title: 'My Page',
  subtitle: 'Description shown in header',
  render: renderMyPage
}
```

### Step 3: Update build.js

Add the marker mapping:
```js
'{{ PAGE_MYPAGE }}': 'pages/mypage.js',
```

### Step 4: Build

```bash
node build.js
```

## IMPORTANT GOTCHAS

### Rewst Jinja2 Processes HTML Component Content

Rewst App Builder runs HTML component content through its Jinja2 template engine **before** rendering it in the srcdoc iframe. Any literal `{%` or `%}` in the compiled HTML will be interpreted as Jinja2 block tags. If Jinja2 can't parse them (it can't — they're JS/regex code), the component silently breaks: the portal loads forever, the browser console shows `SyntaxError: Invalid or unexpected token (at about:srcdoc:1:1)`.

**The rule:** never let `{%` or `%}` appear verbatim in compiled output. Also avoid `{{` and `}}` (Jinja2 variable interpolation delimiters).

If JS code needs to check for or match these sequences, split them across string concatenation or use character-class regexes:

```js
// WRONG — {%  and  %} appear literally in the compiled HTML
if (raw.includes('{%')) { ... }
.replace(/\{%[\s\S]*?%\}/g, '')

// CORRECT — sequences are assembled at runtime, invisible to Jinja2
const JINJA_OPEN = '{' + '%';
if (raw.includes(JINJA_OPEN)) { ... }
const jinjaBlockRe = new RegExp('[{][%][\\s\\S]*?[%][}]', 'g');
.replace(jinjaBlockRe, '')
```

Comments mentioning `{%` or `%}` (even inside `// ...`) also get compiled into the output — reword them to avoid the literal sequences (e.g. "jinja blocks" instead of `{% if %}`).

**Diagnostic signature:** portal/app stuck on loading screen; roadmap (or any other compiled app that doesn't contain these patterns) continues working; console shows `SyntaxError: Invalid or unexpected token (at about:srcdoc:1:1)` and `_app-{hash}.js:13`.

### Boot Overlay Must Stay on One Line

Same root cause as the Jinja2 issue above (Rewst's pipeline processes the compiled HTML before it hits the srcdoc iframe), different symptom: real newlines inside **raw HTML text** — i.e. visible text sitting directly in the HTML body, outside any `<script>` or `<style>` tag — can get turned into the literal two-character sequence `\n` by the time it reaches the page. Since HTML has no escape-sequence concept (only JS/string parsers reinterpret `\n` as whitespace), that literal sequence renders as garbled visible `\n` text scattered around the page.

In every template in this repo, the one place this bites is the **`#loading-overlay` boot screen** — it's the only chunk of user-facing text that lives directly in the HTML body rather than being built by JS at runtime via `container.innerHTML` template literals. JS-built content is immune: the JS engine's own parser correctly reinterprets any mangled `\n` back into a real newline before it ever reaches the DOM.

**The rule:** every `#loading-overlay` div (and everything inside it — spinner, logo `<img>`, status `<p>`) must be written on a single unbroken line, with zero newlines between or within its tags. Compare any two `*-template.html` files for the pattern — they're all collapsed to one line for exactly this reason.

```html
<!-- WRONG — real newlines between tags can become literal "\n" text on screen -->
<div id="loading-overlay" class="fixed inset-0 z-50 flex items-center justify-center">
  <div class="text-center">
    <div id="loading-spinner"></div>
    <p id="loading-status">Loading your workspace…</p>
  </div>
</div>

<!-- CORRECT — one line, no newlines inside the overlay -->
<div id="loading-overlay" class="fixed inset-0 z-50 flex items-center justify-center"><div class="text-center"><div id="loading-spinner"></div><p id="loading-status">Loading your workspace&hellip;</p></div></div>
```

Also prefer `&hellip;` over a literal `…` character in this specific block — cheap insurance against the same pipeline mangling non-ASCII characters.

**This has recurred multiple times** (Config Explorer first, then it got copy-pasted forward into the MSP Client Portal and then the Internal Form Portal). `build.js` now has an automated guard (`checkBootOverlayNewlines`) that scans every template's `#loading-overlay` block and prints a loud warning if it spans more than one line — it runs on every `node build.js` automatically. If you see that warning, fix it before shipping; don't rely on remembering this section.

**Diagnostic signature:** the loading screen briefly shows literal `\n` characters scattered around the spinner/status text before (or instead of) the app rendering.

### CSS Specificity: Accent Metric Cards

The `.card` class has `border: none` which KILLS `border-left` on accent cards at the same specificity. You MUST use the `cardClass` option with `card-accent-{color}`:

```js
// WRONG — border won't show (card's border:none wins)
RewstDOM.createMetricCard({ color: 'teal', solidBackground: false });

// CORRECT — card-accent-teal has higher specificity (.card.card-accent-teal)
RewstDOM.createMetricCard({
  color: 'teal',
  solidBackground: false,
  cardClass: 'card-accent-teal'
});
```

Available accent classes: `card-accent-teal`, `card-accent-fandango`, `card-accent-orange`, `card-accent-error`, `card-accent-warning`, `card-accent-snooze`, `card-accent-bask`

### All JS runs inside a single `<script type="module">` block

Page functions, the RewstApp init, sidebar logic — it's all in one async IIFE inside the template. Page JS files get injected into this scope via markers. This means:
- Page render functions have access to `rewst`, `RewstDOM`, `debugLog`, `switchPage`, etc.
- No imports/exports — everything is in the same function scope
- `window.rewst`, `window.RewstDOM` are set globally for console debugging

### The template HTML file IS the app

`dashboard-spa-main-template.html` contains:
- The HTML structure (sidebar, header, page containers, filter drawer)
- All JavaScript (init, navigation, scroll behavior, event listeners)
- Markers where libraries and pages get injected

The `src/` and `pages/` files are only separate for developer ergonomics. After build, it's ONE file.

### Sticky header behavior

The header shrinks on scroll (subtitle hides, buttons collapse to icon-only). This is handled by CSS classes:
- `.scrolled` — compact mode (added when scrollTop > 50px)
- `.hide-smooth` — slides header up when scrolling down fast
- `.show-instant` — snaps header back when scrolling up
- `.btn-text` elements get `display: none` when `.scrolled`

### Filter drawer

The slide-out filter panel on the right is pre-wired:
- `#open-filter-drawer` button opens it
- `#close-filter-drawer` button and overlay click close it
- Filter containers (`#filter-org-container`, `#filter-date-container`, `#filter-custom-container`) are empty — populate them with RewstDOM components
- CSS: `#filter-drawer.open { transform: translateX(0) }` handles the slide animation

### Toggle switch in header

The toggle switch (`#header-toggle`) is wired up with a change listener. Access its state with:
```js
document.getElementById('header-toggle').checked
```

## Component Reference (RewstDOM)

### Metric Cards
```js
const card = RewstDOM.createMetricCard({
  title: 'My Metric',          // card title (also accepts 'label')
  subtitle: 'Description',     // smaller text under title (also accepts 'description')
  value: '1,234',              // big number displayed
  icon: 'speed',               // Material Icons name
  color: 'teal',               // teal|fandango|orange|success|error|warning|snooze|bask
  solidBackground: true,       // true = gradient bg, false = white card (use cardClass for accent)
  cardClass: 'card-accent-teal', // override CSS class (REQUIRED for accent border cards)
  trend: 'up',                 // up|down|null — shows trend arrow
  trendValue: '+12%'           // text next to trend arrow
});
container.appendChild(card);

// Or with skeleton loading:
RewstDOM.loadMetricCard('#my-target', { ...same options });
```

### Tables
```js
const table = RewstDOM.createTable(dataArray, {
  title: 'My Table',                    // heading above the table
  columns: ['name', 'status', 'count'], // which keys to show
  headers: { name: 'Name', status: 'Status', count: 'Count' },  // display names
  transforms: {                         // custom cell rendering
    status: (val) => `<span class="badge badge-${val === 'OK' ? 'success' : 'error'}">${val}</span>`
  },
  filters: {                            // column filter dropdowns
    status: { type: 'dropdown' },
    date: { type: 'dateRange' }
  },
  defaultSort: { column: 'count', direction: 'desc' },
  pagination: 10,                       // rows per page (default 10)
  paginationOptions: [10, 25, 50],      // page size choices
  searchable: true,                     // full-text search (default true)
  sortable: true,                       // click-to-sort columns (default true)
  workflowId: 'xxx',                    // enables refresh button
  refreshable: true                     // show refresh icon
});
```

### Autocomplete
```js
const auto = RewstDOM.createAutocomplete(items, {
  labelKey: 'name',           // which property to display
  valueKey: 'id',             // which property is the value
  placeholder: 'Search...',
  onSelect: (item) => { },    // callback when item selected
  showClearButton: true,
  maxResults: 10
});
```

### Dropdowns
```js
// Single select
const dropdown = RewstDOM.createStyledDropdown(
  [{ value: '7', label: 'Last 7 days' }, { value: '30', label: 'Last 30 days' }],
  { defaultValue: '30', onChange: (option, value) => { } }
);

// Multi select
const multi = RewstDOM.createMultiSelect(
  [{ value: 'a', label: 'Option A' }, { value: 'b', label: 'Option B' }],
  { placeholder: 'Select...', onChange: (selectedValues) => { } }
);
```

### Alerts (toast notifications)
```js
RewstDOM.showSuccess('Done!');              // green, 4s
RewstDOM.showError('Something broke');      // red, 5s
RewstDOM.showWarning('Watch out');          // amber, 4s
RewstDOM.showInfo('FYI');                   // teal, 4s
// All accept optional second param for duration in ms
```

### Loading Skeletons
```js
RewstDOM.showMetricSkeleton('#target');           // shimmer card placeholder
RewstDOM.showChartSkeleton('#target', '300px');   // shimmer chart placeholder
RewstDOM.showTableSkeleton('#target', 5);         // shimmer table with N rows
RewstDOM.showButtonSkeleton('#target', 130, 52);  // shimmer button placeholder
```

### DOM Helpers
```js
RewstDOM.place(element, '#selector');       // append element to target
RewstDOM.getColor('teal');                  // returns '#009490'
RewstDOM.getColorRgba('teal', 0.5);        // returns 'rgba(0, 148, 144, 0.5)'
RewstDOM.animateNumber(element, '1,234', 1000);  // count-up animation
```

## Rewst API (RewstApp)

The `rewst` object is initialized on boot and available globally:

```js
// Run workflows
await rewst.runWorkflowSmart(workflowId)          // auto-detect trigger, recommended
await rewst.runWorkflow(workflowId, inputs)        // simple test execution (no trigger)
await rewst.runWorkflowWithTrigger(workflowId, triggerId, inputs)  // explicit trigger

// Forms
await rewst.submitForm(formId, fieldValues)
await rewst.debugForm(formId)                      // logs field schemas to console

// Data
await rewst.getAllWorkflows()
await rewst.getRecentExecutions(withTriggerInfo, days, workflowId, includeSubWorkflows, orgIds)
await rewst.getWorkflowTriggers(workflowId)
await rewst.getWorkflowSchema(workflowId)
await rewst.getLastWorkflowExecution(workflowId)
await rewst.getOrgVariable(variableName)
await rewst.getManagedOrganizations()
await rewst.getIntegrationConfigs()

// Context
rewst.getOrgId()                                   // current org ID
rewst.orgId                                        // same thing, property access
```

## CSS Quick Reference

### Buttons
```html
<button class="btn-primary">Primary</button>          <!-- teal bg -->
<button class="btn-secondary">Secondary</button>      <!-- white bg, teal border -->
<button class="btn-tertiary">Tertiary</button>        <!-- transparent, teal text -->
<!-- Sizes: add btn-sm or btn-lg -->
```

### Cards
```html
<div class="card">Default white card</div>
<div class="card card-success">Green success card</div>
<div class="card card-warning">Amber warning card</div>
<div class="card card-error">Red error card</div>
```

### Badges
```html
<span class="badge badge-teal">Teal</span>
<span class="badge badge-success">Success</span>
<span class="badge badge-warning">Warning</span>
<span class="badge badge-error">Error</span>
```

### Colors
CSS variables: `var(--rewst-teal)`, `var(--rewst-fandango)`, `var(--rewst-orange)`, `var(--rewst-bask)`, `var(--rewst-snooze)`, `var(--rewst-quincy)`

Utility classes: `bg-rewst-{color}`, `text-rewst-{color}`, `border-rewst-{color}`

Color names: `teal`, `light-teal`, `fandango`, `orange`, `bask`, `snooze`, `quincy`, `black`, `dark-gray`, `gray`, `light-gray`, `light`, `white`

### Material Icons
```html
<span class="material-icons">icon_name</span>
```
Browse icons at: https://fonts.google.com/icons

### Layout Classes
- `.sidebar` — left nav (240px, collapses to 64px)
- `.main-content` — content area (margin-left matches sidebar)
- `.sticky-header` — top bar (sticky, shrinks on scroll)
- `.page-content` — page container (toggled by nav)

---

# Modules built in this codebase

Each section below documents a subsystem that's been built on top of the template. Keep these short and pointer-heavy — name the file(s) and function(s), describe the contract, and trust the reader to grep for details.

When you add a new subsystem, append a new section here in the same shape.

## Theme System (Dark Mode)

Class-based dark mode via Tailwind CDN. The template configures `tailwind.config = { darkMode: 'class' }` at the top of `<head>`. A pre-render script in `<head>` (before any other CSS or content) sets `<html class="dark">` and an inline `style.backgroundColor` based on a stored preference. Default is dark; only switches to light when the user has explicitly clicked the toggle.

- localStorage key: `rewst-roadmap-theme` (values `dark` / `light`)
- Theme toggle button in the header (`#theme-toggle-btn`) flips the class, syncs the inline bg, and persists the choice
- CSS variables in `src/rewst-override-tailwind.css`:
  - `:root` defines light defaults (`--rewst-white`, `--rewst-light`, `--rewst-light-gray`, `--rewst-dark-gray`, etc.)
  - `html.dark` overrides them with dark equivalents — surfaces map to gray-800-ish, page bg to slate-900-ish
  - Brand colors (`--rewst-teal`, `--rewst-fandango`, etc.) do **not** swap; the brand identity stays consistent across modes
- Native browser widgets (date pickers, scrollbars) inherit dark mode via `color-scheme: dark` on `html.dark` plus a `<meta name="color-scheme" content="dark light">` tag
- Inline `style.backgroundColor` on `<html>` and `<body>` + `overscroll-behavior: none` prevent the browser's default-white from showing during rubber-band overscroll

If you add a new component, prefer CSS-var-based colors (`var(--rewst-white)`) over hardcoded `bg-white` — vars auto-swap, hardcoded values don't. When you must use Tailwind utilities like `bg-white`, pair them with `dark:` variants (`bg-white dark:bg-gray-800`).

## Data Layers

Three objects in `pages/roadmap.js` handle persistence and in-memory state:

- **`RoadmapData`** — manages the row array stored under the `roadmap_data` org variable.
  - `load()` fetches via `rewst.getOrgVariablesWithOrgByName('roadmap_data', rewst.orgId)`, then re-filters by `v.organization?.id === rewst.orgId` (defensive against the fallback scan path returning a cascaded parent variable), seeds `[]` if missing
  - `save(rows)` runs `updateOrgVariables` with the full record (`id`, `name`, `value`, `category`, `cascade`, `orgId`)
  - `_seed(rows = [])` calls `createOrgVariable` with `cascade: false, category: 'general'`
  - `_parseValue(v)` defensively handles JSON-string, already-parsed array, or null
  - `_cachedVar` holds the variable record after load/save; subsequent saves skip the lookup

- **`RoadmapMeta`** — manages the `roadmap_meta` org variable (currently just `hourly_rate`).
  - Hydrated piggyback-style from `RoadmapData.load`'s same fetch via `RoadmapMeta.hydrateFromVariablesList(allVars, myOrgId)` — no extra network call on page load
  - `save({...patch})` merges into existing data and writes via create-or-update depending on whether `_cachedVar` exists
  - `RoadmapMeta.data.hourly_rate` is the read accessor; defaults to `DEFAULT_HOURLY_RATE` (50)

- **`RoadmapState`** — in-memory page state. Holds `rows`, `formState` (open drawer), `editingId`, `view` (`'table' | 'kanban' | 'category'`), `kanbanFilter`. Re-rendered from after every save. Not persisted server-side.

Migration shim `_migrateRow(row)` runs on every load and is idempotent. It rewrites legacy field names (`deadline` → `targetDate`, `hoursSavedPerMonth` → `hoursPerExecution` + `executionsPerMonth`). Once a save happens after migration, the persisted shape catches up and the shim becomes a no-op.

## Org Variable Persistence Pattern

When persisting per-customer state to an org variable, the pattern is:

- Fetch via `rewst.getOrgVariablesWithOrgByName(MY_VAR_NAME, rewst.orgId)` — server-side filtered lookup. Do **not** use `getOrgVariablesWithOrg()` for a known-name fetch: it has a 500-item ceiling and customers with that many variables will get a false miss → load thinks the variable doesn't exist → save creates a duplicate or wipes data. (Real bug, see below.)
- Re-filter the result by `v.organization?.id === rewst.orgId` for cascade safety (the fallback scan path inside the lib method can include parent-org-owned variables)
- Use `createOrgVariable` mutation for first-time seed (with `cascade: false`, `category: 'general'`, `orgId: rewst.orgId`)
- Use `updateOrgVariables` mutation for updates (note: the mutation takes an *array* of update inputs, even when you're updating one — list coercion handles single-object input but explicit array is more explicit)
- Always preserve the existing record's fields on update (`category`, `cascade`, `orgId`) — the mutation expects the full record back

This pattern is reusable for any new per-customer state. Pick a unique variable name and follow the same shape.

### The 500-variable bug — why `getOrgVariablesWithOrgByName` exists

The lib's `getOrgVariablesWithOrg()` defaults to `limit: 500` server-side. In an org with more than 500 total variables, the target variable could sit past the cutoff and silently never come back. The roadmap code then:

1. Treated "not in result set" as "doesn't exist" → seeded `[]` again on every load
2. On first save: didn't find existing variable in the cache → created a fresh duplicate
3. On every subsequent refresh: same cycle, customer's data appeared to wipe itself each time

Hit in a real customer environment (>500 vars). The fix: use `getOrgVariablesWithOrgByName(name, orgId)` which tries a scoped `orgVariables(orgId, name)` GraphQL query first (O(1), no limit), and falls back to a `limit: 5000` scan if the schema doesn't support that shape. Either way, the name-targeted lookup returns a reliable answer regardless of the customer's total variable count.

## Custom GraphQL Query Patches (in `zip-graphql-js-lib-v2-optimized.js`)

- `getOrgVariablesWithOrg`'s query is extended to include `updatedAt` on each variable. This is what powers the "Last saved" indicator at the bottom of the roadmap page. The lib's `getOrgVariables` (non-With-Org variant) was *not* patched — use `getOrgVariablesWithOrg` if you need `updatedAt`.
- `getOrgVariablesWithOrgByName(name, targetOrgId)` is a non-upstream addition. Tries the scoped `orgVariables(orgId, name)` query first, falls back to a high-limit `visibleOrgVariables` scan. Use this instead of `getOrgVariablesWithOrg()` whenever you know the variable name you're looking for — bypasses the 500-item ceiling that bit a real customer.
- `getOrgVariable(name)` was reimplemented to call `getOrgVariablesWithOrgByName(name, this.orgId)` internally instead of `getOrgVariables()` + client-side filter. Same shape of fix — the old implementation had an even tighter (100-item) ceiling because `getOrgVariables()` defaults to `limit: 100`. Anyone calling `rewst.getOrgVariable('foo')` now gets the safe lookup path automatically.
- `runWorkflowWithTrigger` / `_executeWithTrigger` / `_waitForCompletion` / `getExecutionStatus` all gained an optional `orgId` override (via `options.orgId` on `runWorkflowWithTrigger`, threaded down from there), defaulting to `this.orgId` so every pre-existing call site is unaffected. Needed because the `testWorkflowTrigger` mutation's execution context is determined by the `orgId`/`organization` fields in its input, not just the trigger-instance `id` — see HaloPSA Asset Manager → "every customer loaded Acme's own data" for the full story. Pass `orgId` whenever the trigger instance you're running belongs to a different org than the one currently logged in.

## Drawer + Popover Infrastructure

The slide-out drawer in the template HTML is generic — its title (`#drawer-title`) and body (`#drawer-body`) are both populated dynamically. Two helper functions are exposed on `window`:

- `window.openDrawer()` — slides the drawer in (also forces `transform: translateX(0)` inline to win over Tailwind class race conditions)
- `window.closeDrawer()` — slides it out and clears the inline transform

Two distinct drawer contents (both in `pages/roadmap.js`):

- **Edit drawer** — `_openRoadmapDrawer(row | null)` populates the body with the row form (Name, Type, Category, Effort, Priority, Status, Assigned Stakeholder, Target Date, Hours per Execution, Executions per Month, Notes) plus Save / Cancel / Delete buttons. `_handleDrawerSave` validates required fields (Name, Category) and fires a soft warning if ROI fields are zero. Delete uses a native `confirm()` for the safety step.
- **Settings drawer** — `_openSettingsDrawer()` populates the body with the hourly-rate input. `_handleSettingsSave` validates and writes via `RoadmapMeta.save`.

The cell-edit popover is a singleton (`_ensureCellEditPopover()`) lazy-created on `document.body`. It's reused across:

- **Enum editor** (`_openCellEditor` for `type` / `effort` / `priority` / `status` / `category`) — renders option buttons with dot indicators
- **Text editor** (`_openTextCellEditor` for `name` / `assignedStakeholder`) — text input with Save / Cancel, Enter to commit, Esc / outside-click to cancel, optional `required` validation
- **Date editor** (`_openDateCellEditor` for `targetDate`) — embeds the custom date picker; click a day auto-commits

Shared positioning lives in `_positionCellPopover(popover, cellEl)`:

1. Pin popover offscreen (`left: -9999px`)
2. `requestAnimationFrame` → measure the rendered dimensions
3. Position below the cell by default; flip above only when `popover height > space below AND space above > 8px`
4. Nudge left if it would overflow the viewport right edge
5. Fallback dimensions (280×300) if measurement returns 0

The dark-mode bg pinning rules in the CSS (`html.dark .rewst-table-container .bg-white`, etc.) prevent a brief white flash during re-render when Tailwind's JIT is catching up to dynamically-inserted classes.

## Custom Date Picker

`_renderDatePicker(initialValue, { onSelect, onClear })` in `pages/roadmap.js`. Returns a DOM element styled to match the rest of the page. Layout:

- Header: prev-month chevron · "Month Year" · next-month chevron
- Day-of-week row (S M T W T F S)
- 6×7 grid of date cells. Current month is bold; previous/next month tail cells are faded and non-clickable
- Footer: Clear · Today (both auto-commit)

Behavior:

- Initial value parsed from `YYYY-MM-DD` string sets the viewed month and selected cell
- Selected cell renders with teal background + white text
- Today (when not selected) gets a teal ring outline
- Clicking a day calls `onSelect(iso)` immediately — no separate "OK" button
- Today / Clear buttons in the footer call `onSelect(todayIso)` or `onClear()`

Used in two places: the drawer's Target Date field (with an outside-click overlay dismissal) and the inline date cell editor (inside the popover). Both got native `<input type="date">` originally; the picker replaced it because the native widget couldn't be themed reliably across browsers.

## View Toggle Pattern

The top-of-content area has a three-button segmented control (`_renderViewToggle`) for switching between Table / Kanban (by status) / By Category. The state lives in `RoadmapState.view` and persists in localStorage as `rewst-roadmap-view`.

The dispatcher inside `_renderRoadmapBody` reads `RoadmapState.view` and calls either `_renderTableView(rows)` or `_renderKanbanView(rows, groupBy)`. Kanban grouping accepts `'status'` (5 columns) or `'category'` (6+ columns with an optional "Uncategorized" trailing column when rows lack a category).

Drag-and-drop in both kanban modes uses HTML5 native drag events. The card's `dragstart` puts the row id in `dataTransfer`; the destination column's `drop` handler reads the id, mutates the row's `status` or `category` (based on the column's `dataset.groupField`), and saves. Dropping into the "Uncategorized" column is a silent no-op (you can't un-categorize via drag).

## Hero Tier + Overview Strip

Hero strip (`_renderHeroTiles`): three tiles in a `grid-cols-1 md:grid-cols-3` layout.

- **Currently Saving** — sum across `status === 'Deployed'` rows, green accent
- **Potential to Save** — sum across all non-Deployed rows, fandango accent. Subtitle breaks down into "X in flight · Y not started · Z blocked"
- **Value by Category** — compact list of all 6 categories with colored dots and $/mo, sorted by value desc. "Uncategorized" appears as an extra row if any rows have empty category

Overview strip (`_renderSummaryCards`): four cards in `grid-cols-1 md:grid-cols-2 lg:grid-cols-4`.

- **Roadmap Total** — count + total hours/mo + total $/mo
- **Completed** — count of Deployed + their hours/$
- **In Progress** — count of In Progress + Testing combined (label "in deployment") + their potential hours/$
- **Blocked** — count + blocked hours/$ (what would be saved if unblocked)

Math contract:

- `_monthlyHoursFor(row)` = `(parseFloat(hoursPerExecution) || 0) × (parseFloat(executionsPerMonth) || 0)`
- `_sumHours(rows)` aggregates across an array
- Dollar values = `hours × RoadmapMeta.data.hourly_rate` (default `DEFAULT_HOURLY_RATE`)
- Formatters: `_fmtDollars(n)` (Intl.NumberFormat, 0 fraction digits, $1,234), `_fmtHours(n)` (one decimal max, no trailing .0)
- `_parseRewstTimestamp(value)` is defensive about ISO / RFC strings, numeric epoch (seconds or ms), and numeric-string epoch. Returns `null` for unparseable values so the "Last saved" indicator hides itself instead of showing "Invalid Date"

## Badge Token System

`BADGE_STYLES` (in `pages/roadmap.js`) maps six color keys (`teal`, `fandango`, `orange`, `success`, `error`, `gray`) to CSS rules that reference vars: `color: var(--badge-teal-text); background-color: var(--badge-teal-bg);`. Vars are defined in `:root` (light mode: muted pastels, dark text) and overridden in `html.dark` (brighter brand-family text, ~22-28% alpha bg).

`BADGE_MAP` maps enum values to color keys per field. New enum columns need both:

```js
ROADMAP_ENUMS.myNewField = [...values];
BADGE_MAP.myNewField = { 'Value A': 'teal', 'Value B': 'fandango', ... };
```

`_badge(text, colorKey, opts)` generates the chip HTML. Pass `{ editable: true, rowId, field }` to make the chip click-to-edit (the table component handles the click delegation; the cell-edit popover dispatcher routes to the right editor).

## Sort Keys for Ranked Enums

The shared table library does numeric coercion before falling back to string sort. For ranked enums like Low/Medium/High this gives wrong ordering (all parse to NaN → alphabetic). Pass `sortKeys` in the table options to override:

```js
sortKeys: {
  effort:   { Low: 1, Medium: 2, High: 3 },
  priority: { Low: 1, Medium: 2, High: 3 },
  status:   { 'Not Started': 1, 'In Progress': 2, 'Testing': 3, 'Deployed': 4, 'Blocked': 5 },
}
```

The library also has an ISO-date short-circuit so `YYYY-MM-DD` columns sort chronologically (the lexicographic sort matches chronological order for that format). No special config needed for date columns.

## Library Customizations Worth Knowing About

These are non-upstream diffs on the shared library files. If the lib ever gets a new official version, re-apply these.

`src/rewst-dom-builder.js`:

- Table container, alternating rows, headers, and search input got `dark:` Tailwind variants
- Filter dropdown menus + checkbox option text got dark variants and `accent-rewst-teal` for the check color
- `createMultiSelect`: the outer `tagsContainer` and `dropdownMenu` got `dark:bg-gray-800` + `dark:border-gray-600` — the original `bg-white` stayed white in dark mode and looked like a stark light island
- Table sort comparators added: `sortKeys` option for ranked enums; ISO date short-circuit
- Table skeleton (`showTableSkeleton`) got dark variants on container, divider, and shimmer bars
- `createForm`'s `DROPDOWN`/`SELECT` field type no longer renders a native `<select>`. Native select popups are drawn entirely by the OS/browser — unstylable, unpositionable — and were visually overlapping other form fields. It now renders a custom div-based menu (absolutely positioned, checkmark rows, closes on outside-click), matching the pattern `MULTISELECT` already used. Wire-compatible: the value still lands in `formValues[schema.name]` and the submission payload unchanged, `enumSourceWorkflow` cascade/refresh behavior unchanged. One real behavior change: since neither `DROPDOWN`/`SELECT` nor `MULTISELECT` are native form controls anymore, the browser's built-in `required` constraint validation can't see them — the form's submit handler now does its own required-field check for those two types before submitting (previously only `MULTISELECT` had this gap silently; now both are explicitly validated). A failed `enumSourceWorkflow` load (e.g. the option-generator workflow isn't shared/cascaded to the currently selected org) now shows directly on the closed field ("Couldn't load options") instead of only a transient toast. Opening the field's menu shows that same friendly message plus a "Show details" toggle that reveals the workflow ID and raw error reason — tiered on purpose, since these forms get used by a mix of skill levels and not everyone hitting the error is equipped (or needs) to act on the raw workflow ID.
  - **Regression this introduced, now fixed:** a native `<select>`'s `.value` is always stringified by the browser even if you assign it a number/boolean. The custom widget above stores `option.value` as a plain JS property with no such coercion — so an `enumSourceWorkflow` item with a numeric id, or a `schema.enum` entry that wasn't already a string, could land in `formValues` as a number/boolean instead of a string. That silently broke `evaluateFieldConditions`' equality check (see the `zip-graphql-js-lib-v3.js` / `zip-graphql-js-lib-v2-optimized.js` entries below) for any show/hide condition keyed off that field — reported live as "hidden fields aren't staying hidden" on the Internal Form Portal's New User Request form. Fixed with a `toOptionValue()` helper in the `DROPDOWN`/`SELECT` case that coerces every option value (and the initial `formValues[schema.name]`/`schema.default` seed) to a string, restoring native-`<select>` parity.
- `createForm`'s form-level description (`formData.description`) and per-field help text (`schema.description`) now render via `innerHTML = this._markdownToHtml(...)` instead of `.textContent`. `textContent` was flattening any formatting (bold, headers, line breaks) that Rewst's own direct form link renders — reported live as "text field formatting doesn't work in the app, like it does at the direct link." Same trust model as the pre-existing static `TEXT` field type, which already used `_markdownToHtml` unescaped — this content comes from whoever built the form in Rewst, not from arbitrary end-user input.

`src/rewst-override-tailwind.css`:

- CSS var swaps for dark mode (neutral surface tokens, badge tokens)
- `card-accent-success` class added (wasn't in the upstream `card-accent-*` set)
- `html.dark .rewst-table-container .bg-white` etc. pin dark surface colors at higher specificity than Tailwind's generated `dark:` rules — prevents JIT-lag flash when new rows insert
- `overscroll-behavior: none` + `background-color: var(--rewst-light)` on html and body prevent white-bounce overscroll
- Dark mode alert overrides (tinted dark bg + brighter brand-family text) for toast notifications — prevents the bright pastel "flash" when a toast slides in

`src/zip-graphql-js-lib-v2-optimized.js`:

- `getOrgVariablesWithOrg` query includes `updatedAt`
- `getOrgVariablesWithOrgByName(name, targetOrgId)` added — scoped name+orgId fetch with high-limit scan fallback. Bypasses the 500-item ceiling that wipes customer data in large-variable orgs.
- `getOrgVariable(name)` reimplemented to delegate to `getOrgVariablesWithOrgByName` — same fix for the value-only fetch path (old impl used `getOrgVariables()` with a 100-item default cap).
- `evaluateFieldConditions(field, formValues)` now normalizes both sides of the comparison instead of using strict `===` (`normalizeConditionValue`: booleans → `'true'`/`'false'`, everything else → `String(v).trim()`, nullish → `''`). Rewst's form-condition builder commonly stores `requiredValue` as a string, but a live form value can legitimately be a different JS type — a `CHECKBOX` field's `formValues` entry is a real boolean (`e.target.checked`), and a custom dropdown/select widget can carry through whatever raw type its option data used (see the `toOptionValue` fix under `rewst-dom-builder.js` above). A strict `===` silently failed on any such mismatch — the field's condition just stopped firing, with no error anywhere — which is what a form with a checkbox- or dropdown-driven show/hide condition would experience as "hidden fields aren't staying hidden."
- `_buildFormSubmissionLink(triggerInstanceId)` added — builds Rewst's "dynamic form link" shape, `https://app.rewst.io/form/{triggerInstanceId}`. First built as a proposed fix for the Internal Form Portal builder-view bug below, then **disproven live**: this link resolves the org from the *logged-in viewer's own org membership*, not from the `triggerInstanceId` passed in — an internal engineer logged in as e.g. "Rewst Staff" got "Could not find form with trigger ID ... for Rewst Staff" regardless of which customer org's instance id was passed. There is no known Rewst URL that lets a viewer submit a form "as" an org other than their own logged-in org. Only safe to use when the viewer's own org already IS the target org (a genuine external customer opening their own form) — i.e. Customer Portal's use case, never Internal Form Portal's or Customer Portal Admin's. For any case where an internal/MSP viewer needs to act on behalf of a *different* org (Internal Form Portal, HaloPSA Asset Manager's customer picker, etc.), `RewstDOM.createForm()` driven by `rewst.orgId` (mutated to the target org) remains the only mechanism in this codebase that actually respects the selected org.

`src/zip-graphql-js-lib-v3.js` (used by the form-heavy portals — Client Portal, MSP, Internal Form Portal, Customer Portal, Customer Portal Admin, End-User Portal — instead of v2-optimized):

- Same `evaluateFieldConditions` normalization fix as `zip-graphql-js-lib-v2-optimized.js` above — applied to both files identically since each portal build picks one or the other and they'd otherwise drift (see the boot-overlay bug's "fixed in one clone, not the other" history for why that's worth calling out explicitly).
- `_getForm`'s condition resolution defensively re-parses `sourceField.schema` if the API returns it as a JSON string rather than a parsed object, and falls back to a `condition._resolvedSourceField` if `sourceField` itself comes back null (an unresolved reference despite `sourceFieldId` being populated).

## Toast / Soft Warning Convention

Toasts come from `RewstDOM.showSuccess / showWarning / showError / showInfo`. They stack vertically. The convention for "saved with caveats" is to fire two toasts in sequence:

```js
RewstDOM.showSuccess('Updated');                              // 4s, green
RewstDOM.showWarning("Heads up — …", 6000);                   // 6s, amber
```

The success toast confirms the operation succeeded; the warning surfaces a non-blocking nuance ("this row won't show up in your value totals because hours/exec are 0"). Don't combine them — let the user see the operation succeeded first, then read the caveat.

## Category Taxonomy (REPLACED — see Tag Taxonomy below)

> The single-select `category` field was replaced by a multi-select `tags` field. The section below is preserved for historical context only — `ROADMAP_ENUMS.category` / `BADGE_MAP.category` no longer exist in the code.

Six business-outcome categories used to live in `ROADMAP_ENUMS.category`:

- Onboarding & Lifecycle
- Security & Compliance
- IT Operations & Help Desk
- Cost & License Management
- Reporting & Visibility
- Customer Experience

Was required on every row; drove the "Value by Category" hero tile and the "By Category" kanban grouping. Director-driven feedback flipped this to multi-select tags; see the next section.

## Benefit Tag Taxonomy + Multi-Select Pattern

The user-facing label is **"Benefit Tags"** everywhere in the UI (drawer field, table column header, inline editor placeholder, toast messages). The underlying data field stays as `row.tags` for code/data continuity, but every user-visible reference says "benefit tags."

`ROADMAP_ENUMS.tags` is a **7-value benefit-oriented list**. Benefit tags describe the *business outcome* an automation delivers, not what the automation does. ("Onboard New User" is the automation; "IT Team Efficiency" is the benefit tag.) Earlier iterations used 13 descriptor-style tags and a single-select `category` — both got collapsed into this benefit set after director feedback that descriptor tags don't tell the business-leader story.

The 7 benefit tags + their BADGE_MAP color:

- **IT Team Efficiency** (teal) — frees up the IT/MSP team
- **Employee Experience** (success / green) — improves end-employee experience
- **Customer Experience** (fandango) — improves end-customer outcomes
- **Security & Compliance** (error / red) — risk reduction, audit-readiness
- **Cost Reduction** (orange, defensive) — money you would've spent that you didn't (license consolidation, error-cost reduction)
- **Revenue Capture** (orange, offensive) — money you would've missed that you recovered (billing reconciliation, expiring contract follow-up, license under-billing audits)
- **Service Quality** (gray) — reliability, SLA, accuracy

### Cost Reduction vs Revenue Capture

These two are intentionally separate even though both are financial. Cost Reduction is *defensive* (avoiding spend); Revenue Capture is *offensive* (capturing missed income). The board-level conversations they trigger are different — "we cut $X in licensing" vs "we recovered $X in missed billings." Different stories, different automations.

They share the `orange` badge color because the palette only has 6 base colors and the label text disambiguates them. If real usage shows visual confusion, a new color can be added to `BADGE_STYLES` + the CSS var system later.

### General

Benefit tags are **optional** on a row (no required validation). Rows with no tags surface in hero tile coaching ("Add benefit tags to your N automations…") and footers ("N without benefit tags").

### Migration

Two layers of legacy data both auto-migrate in `_migrateRow`:

- `LEGACY_CATEGORY_TO_TAG` — the original 6 single-select category names → new 6 benefit tags. Wraps the value in a 1-element array.
- `LEGACY_TAG_TO_TAG` — the intermediate 13-tag descriptor names (e.g. `'Onboarding'`, `'Patch Management'`) → new 6 benefit tags. Two old tags can collapse to the same new tag; the shim de-duplicates after mapping.

Both shims are idempotent. Once a row is saved after migration, the persisted shape catches up.

### Where tags surface

- **Drawer** — multi-select widget (`RewstDOM.createMultiSelect`) via the `_tagsMultiSelectFor` helper. Always clone the row's tags array on drawer open (`tags: [...existingRow.tags]`) so edits don't mutate the persisted row until Save.
- **Table Tags column** — multiple chips per row. Click anywhere on the cell opens an **inline multi-select popover** (`_openTagsCellEditor`) — 6 checkboxes + Done button, lives in the singleton cell-edit popover on `document.body`. Commits on Done click OR on outside click (tracked via a MutationObserver on the popover's `class` attribute → when it gains `hidden`, commit runs). A `committed` flag prevents double-save when both fire.
- **Search** — tags array → `String(["a","b"]) → "a,b"` in the table lib's search path, so search-by-tag-name works without extra wiring.
- **No dropdown filter on Tags column** — the shared table library does Set membership against the raw cell, which doesn't work for array values. Search + the hero tiles cover the gap.

### Why no kanban "By Tag" view

Was tried, removed. Multi-membership made the kanban confusing: cards appearing in multiple columns, drag-drop semantics ambiguous (additive? replace?). The Tag Coverage / story tiles in the hero strip carry the per-tag story instead. Toggle is now just Table / Kanban (status).

## Hero Tiles

Two tiles in the top strip, aimed at a business leader scanning the page:

- **"Business Impact By Benefit"** (fandango, `md:col-span-2` — takes 2/3 of the strip) — combined table-like view. Per benefit tag, one row showing **LIVE** (Deployed count) and **COMING** (non-Deployed count) side by side. Solves the "multi-tag to one story" problem the previous per-tile design had: a board member can see "in Security & Compliance I have 1 live and 3 coming" in a single glance, even though those automations may also count toward other benefits elsewhere in the table. Built by `_renderBusinessImpactTile(deployedRows, nonDeployedRows)`.
- **"By The Numbers"** (teal, `md:col-span-1` — takes 1/3) — current `Xh / mo saved today` + potential `Yh / mo potential when shipped`. Estimation caveat lives permanently on this tile (`info` icon + italic gray text): "Estimated from the hours-per-execution × executions-per-month you entered…". Single source of the estimation framing — no duplicate caption on the overview cards strip.

### Business Impact tile mechanics

- Each row uses a 3-column CSS grid: `grid-template-columns: 1fr 70px 70px;` so the LIVE / COMING numbers stay vertically aligned across rows
- Tags sorted by total `(live + coming)` desc, ties broken by `live` desc — surfaces strongest impact areas first
- Tags with zero in both columns are hidden to keep the tile tight (6 tags max showing only those with activity)
- Zero counts in either column render gray; non-zero counts render bold dark — eye lands on the real activity
- Footer shows the unified status flow: `1 deployed · 3 in flight · 2 not started · 1 blocked · N untagged`
- Empty state when no rows: "No automations on the roadmap yet — add one to start tracking business impact."
- Coach state when rows exist but none are tagged: "Add benefit tags to your N automations to see business impact by area."

When adding a new tag, two places need updating: `ROADMAP_ENUMS.tags` and `BADGE_MAP.tags`. The Business Impact tile auto-includes any new tag without code changes.

### Why the two old story tiles were combined

The previous structure ("What You're Getting Today" + "What's On The Way" as separate compact-list tiles) forced the reader to bounce between two tiles to assemble the full picture for any benefit area. The combined tile gives one row per benefit with both states visible, which matches the actual question a business leader asks: *"in each area I care about, where am I and where am I going?"*

## Print / Export

Header button (`#print-btn`) triggers `window.print()`. The CSS in `src/rewst-override-tailwind.css` has an `@media print` block that:

- Forces light-mode CSS vars regardless of dark/light state — saves ink, reads better on paper
- Hides chrome the user doesn't need on paper: sidebar, header button cluster, drawer + overlay, popovers, alerts, view toggle, table search input, table pagination, edit/action buttons
- Sets `@page { size: letter landscape; margin: 0.5in; }` — wide tables fit better landscape
- Adds `page-break-inside: avoid` to rows + cards so they don't split awkwardly
- Reasserts `display: table-header-group` on `thead` so the table header repeats on every printed page

The click handler in `renderRoadmapPage` toggles a `print-prep` class on `<body>` for any future per-state print tweaks, then calls `window.print()`. The class is cleared on `afterprint` (with a 5s setTimeout fallback in case the event doesn't fire).

Users can pick "Save as PDF" in the browser print dialog to export — no separate PDF lib needed.

## IT Troubleshooting App — Sidebar + registerPage Hybrid Template

New standalone App Builder app (`it-troubleshooting-template.html` + `pages/it-troubleshooting.js`, compiled to `dist/it-troubleshooting-compiled.html`, registered as its own `BUILDS` entry in `build.js`). Single page today ("Ask a Question"), built with room to add sibling IT tools later via the sidebar.

This template merges two patterns that had drifted apart in this repo:

- The **boot overlay + `registerPage`/`navigateTo` pattern** (from `huntress-recon-template.html` / `config-explorer-template.html`) — a `_pages` registry, `registerPage(name, fn)`, `navigateTo(name)` that clears and re-renders a single `#page-content` mount point, plus a boot-time loading overlay that fades out once `rewst.init()` resolves.
- The **sidebar multi-page nav** (from `dashboard-spa-main-template.html`) — fixed sidebar, collapsible, `data-page` links, sticky header with title/subtitle that updates on page switch.

Previously no template combined both — the sidebar template used direct `renderXPage()` functions with no boot overlay, and the boot-overlay templates had no sidebar (single page only). This hybrid is now the reference pattern for **any new multi-page standalone app**: sidebar `<a>` tags carry `data-page`, `data-title`, `data-subtitle` attributes; their click handler updates the header text directly from those attributes and calls `navigateTo(pageName)`. Page modules still use `registerPage('name', async function(container) {...})` exactly like huntress-recon/config-explorer — just add a new `<a class="sidebar-item">` entry plus a new `pages/*.js` file registered via a new marker in `build.js`.

Logging convention in `registerPage`-style page modules is `console.error('[TagName] ...', error)` — there's no shared `debugLog`/`debugError` helper here (that's specific to the older `dashboard-spa-main-template.html` boot script, where those helpers are defined in the same closure the page code is injected into).

**Sidebar header title clipping:** the sidebar is a fixed 240px (`.sidebar` in `rewst-override-tailwind.css`), and the header row packs an icon + app name + collapse chevron into it. `dashboard-spa-main-template.html`'s original "My App" placeholder was short enough to never expose this, but a real app name like "IT Troubleshooting" overflowed and got hard-clipped mid-letter (no ellipsis) because the title span only had `whitespace-nowrap` with no `truncate`/`min-w-0`. Fix, now applied here: give the icon+text wrapper `min-w-0` (required for `truncate` to work inside a flex child), give the icon and the collapse button `flex-shrink-0` so they never lose space to the text, and put `truncate text-sm` (not `whitespace-nowrap`) on the title span, plus a `title="..."` attribute so the full name is still available on hover. Apply the same combo to any future sidebar app name in this hybrid template rather than assuming a short name will always fit.

### Brain workflow trigger — real gotcha worth generalizing

The target workflow (CW Ticket Teams Chat Brain, workflow ID `00000000-0000-0000-0000-000000000014`) is triggered today by a Teams-reply webhook — it has no trigger an App Builder app can safely call. `rewst.runWorkflowSmart()` auto-selects "the first enabled trigger with an org instance," which is unsafe once a workflow has two triggers (Teams webhook + a new app-facing one) — it could silently pick the wrong one. The fix pattern, now used in `pages/it-troubleshooting.js`:

1. Don't call `runWorkflowSmart`. Call `rewst.getWorkflowTriggers(workflowId)`, find the trigger by its **specific known ID** (a constant in the page file), find its `orgInstances` entry matching `rewst.orgId`, then call `rewst.runWorkflowWithTrigger(instance.id, trigger.id, inputData, options)` explicitly.
2. This means workflows that need an app-facing entry point alongside an existing webhook/Teams/email trigger need a **second trigger added in Rewst** (manual/app-style) feeding the same downstream logic — not a repurposing of the existing trigger. The app-facing trigger's ID is a required config constant (`APP_TRIGGER_ID` in the page file) that can't be known until that trigger exists in Rewst; the page fails with a clear "not configured yet" error rather than guessing.

This generalizes beyond this one app: any time an app needs to call a workflow that was built for a different front door (Teams, email, webhook), assume a second trigger is needed and resolve it explicitly by ID rather than trusting auto-detection.

## Client Portal (separate App Builder app)

Customer-facing portal compiled as a **second output** — `dist/client-portal-compiled.html` — from its own template (`portal-template.html`) + page (`pages/portal.js`). Built by the same `node build.js` run; the roadmap app is untouched. `build.js` is configured with a `BUILDS` array — append a new entry to add another compiled output.

This app has gone through more than one shape over its life — an earlier iteration was a config-driven form catalog (an org variable listing which forms to show, with a locked/no-config default state); the current iteration (documented below) is an org-picker + recent-activity + form-list dashboard, built directly against live Rewst data with no org-variable config layer at all. If a future need resurfaces for admin-curated per-customer visibility (hide certain forms, custom labels/categories, an opt-in "locked until configured" default), the **Org Variable Persistence Pattern** (see above) and the Internal Form Portal's tag-based grouping/hiding pattern are both reusable starting points — neither is wired into this app today.

The portal has no sidebar. Single content area, dark theme only (no toggle) — same "no light/dark switch" choice as Internal Form Portal, for the same reason (a customer-facing tool doesn't need the dev-facing dark/light toggle the roadmap has). Because it's dark-only rather than class-toggle-based, it should carry `<meta name="color-scheme" content="dark">` if it ever grows a native date/time input — see the Internal Form Portal's "dark-mode picker popup" gotcha elsewhere in this file for why that bites specifically on native browser widgets, not on anything JS-rendered.

### Views

No router/`PortalState.view` — the page swaps `container.innerHTML` directly between three states:

- **Home** — a searchable grid of org cards (`renderOrgCards`), parent org first then every managed client org, alphabetically sorted. Clicking a card calls `pickOrg(orgId)`.
- **Org detail** (`showOrgView`) — once an org is picked: a **Recent Activity** feed (submissions in the last `RECENT_DAYS` days, capped at `RECENT_LIMIT`) front-and-center, plus a form list in the sidebar for starting a new submission. `rewst.orgId` is mutated to the selected org for as long as that view is open, so every library call underneath (form schema fetch, option-generator workflows, submission) runs in that org's context — same cross-org-mutation pattern used elsewhere in this codebase (see Internal Form Portal, Customer Portal + Admin below); the same gotchas about `id` alone not pinning execution context apply here too.
- **Execution detail** (`renderExecutionDetail`) — clicking a Recent Activity row shows that submission's inputs/outputs as a formatted key-value tree, instead of the recent-activity list or the form.

### Data flow — building a per-org form availability map

`loadData()` calls `getManagedOrganizations()` and `getAllForms()` in parallel, then resolves which orgs each form is actually usable in: for every trigger on every form, `_getTriggerInfo(triggerId)` resolves the owning workflow ID, `getWorkflowTriggers(workflowId)` fetches that workflow's full trigger (with `orgInstances`), and the result is folded into `formOrgTrigger` — a `formId → Map<orgId, triggerId>` index. `formsForOrg(orgId)` filters `allForms` against this index, so a form only appears for an org if a real, enabled trigger instance exists for it — the same "resolve explicitly per org, don't assume every org has every trigger" discipline documented in the Internal Form Portal and HaloPSA Asset Manager sections, applied here to filter a list rather than to pick one instance to execute.

The same pass also builds `formWorkflowIds` (every workflow ID that backs at least one form) and `workflowToForm` (workflow ID → form ID), both consumed by the Recent Activity fast path below.

### Recent Activity — `priorityWorkflowIds` fast path

`loadRecentSubmissions(orgId)` calls `rewst.getRecentExecutions(false, RECENT_DAYS, null, false, [orgId], { priorityWorkflowIds: formWfIds })` — two deliberate choices, confirmed roughly 10x faster than the naive call on a chatty org:

1. `includeTriggerInfo: false` — trigger-info enrichment runs an extra `getContexts()` per execution (needed to backfill submitter name for Form Submission executions), which was the actual source of multi-second load spikes. The page doesn't need it for the main render: `workflow.id` plus the already-cached `workflowToForm` map gives the form name and click-through target without it.
2. `priorityWorkflowIds: formWfIds` — tells the lib's chunked fetcher (`_fetchExecutionsByWorkflowChunks` in both graphql libs) to scope the query server-side to just this app's form-backing workflows, instead of pulling every execution for the org and discarding most of it client-side. `pages/customer-portal.js` and `pages/end-user-portal.js` use the identical `{ priorityWorkflowIds }` pattern for the same reason — if a future portal needs a fast per-org recent-activity feed, reuse this shape rather than a plain `getRecentExecutions` call.

Cached per org (`recentSubmissions` Map, 60s freshness window) so flipping between org cards doesn't re-fetch on every switch; explicitly refreshed after a successful submission for that org and on manual refresh.

### Branding — inline JS constants, not a separate theme CSS file

Brand color/logo/contact info live as a small block of constants at the top of `registerPage('portal', ...)` in `pages/portal.js` (`TEAL`, `AMBER`, `NAV_BG`, `LOGO_URL`, `LOGO_MARK_URL`, and an `ACME_CONTACT` object for the footer's address/phone/email). To re-skin this app for a different client: swap those constants, the two logo URLs, and the contact block — no separate CSS file to touch. `portal-template.html`'s inline `<style>` block only sets the page background/spinner colors and should stay in sync with `NAV_BG`/`D.page` from `pages/portal.js`.

This app used to ship a separate swappable theme CSS file (mapping brand vars onto the shared Rewst CSS tokens); that file was removed when the app was rebuilt around inline constants instead. If a future app wants a second, app-specific CSS file layered on top of the base theme instead of inline JS constants, **Customer Ops Portal**'s `src/customer-ops-theme.css` is the current live example of that shape — it's loaded via its own `{{ PORTAL_THEME }}` marker, after `rewst-override-tailwind.css`, so its `:root` overrides win (it defines its own `--ops-*` namespace for hand-rolled chrome rather than remapping the shared `--rewst-*` tokens, which is a reasonable variant to pick from depending on how much of the shared component library a given app reuses).

## HaloPSA Asset Manager (separate App Builder app)

Internal operational dashboard for HaloPSA assets — `it-asset-manager-template.html` + `pages/it-asset-manager.js`, compiled to `dist/it-asset-manager-compiled.html`, registered as its own `BUILDS` entry. No sidebar (one view) — uses the `registerPage`/`navigateTo` boot-overlay pattern (same as `huntress-recon-template.html`/`it-troubleshooting-template.html`), but pulled the generic `#filter-drawer` (`#drawer-title`/`#drawer-body` + `window.openDrawer`/`window.closeDrawer`) out of `dashboard-spa-main-template.html` into this no-sidebar shell, since it's reused for both the Filters panel and the asset detail/edit panel. Reuses `RewstDOM.createTable`/`createMetricCard`/`createMultiSelect`/`createStyledDropdown`/`createAutocomplete` rather than the hand-rolled inline-style approach `huntress-recon.js` uses — this app is data-dense (search/sort/filter/group) where the shared component library pulls more weight.

### Data flow

Four workflows, all called via `rewst.runWorkflowSmart(id)` with no inputs for the three GETs:

- `GET_ASSET_STATUSES` (`00000000-0000-0000-0000-000000000002`) → array of `{id, name, sequence, lookupid, ...}`
- `GET_CLIENT_ASSETS` (`00000000-0000-0000-0000-000000000003`) → `{record_count, assets: [...]}`
- `GET_CLIENT_USERS` (`00000000-0000-0000-0000-000000000004`) → `{record_count, users: [...]}`
- `UPDATE_ASSET` (`00000000-0000-0000-0000-000000000005`) → posts the Halo `/api/Asset` payload

All three GETs load in parallel via `Promise.allSettled` in `loadAll()` — a failed status/user fetch degrades gracefully (toast warning, empty array, page still renders); a failed asset fetch shows a full error state since there's nothing to show without it. `extractArray(result, preferredKeys)` normalizes the workflow output defensively (`result.output` may be the array directly, or wrapped under `output.assets`/`output.clientAssets`/etc — tries preferred keys first, then recursively grabs the first array found anywhere in the payload up to 3 levels deep). This same helper is reused for statuses/assets/users with different `preferredKeys`.

### Status handling — single source of truth for status-name matching

`AssetState.statusById` is rebuilt from `GET_ASSET_STATUSES` on every load (`buildStatusIndex()`), keyed by both `id` and `lookupid` (defensive — HaloPSA's asset `status_id` field isn't guaranteed to line up with one or the other, so both get indexed). `statusNameFor(asset)` is the only place that reads `statusById[asset.status_id]`.

Three predicate functions are the **only** places status names get string-matched anywhere in the file, and everything else (badge color, metrics, assignment rules) calls into them instead of re-matching names:

```js
isActiveStatus(name)            // exact match, case-insensitive — "Active" only, NOT "Inactive"
isClientStockOrEnRoute(name)    // substring match — "client stock" or "en-route"/"en route"/"enroute"
isBrokenOrMissing(name)         // substring match — "broken" or "missing" (metrics only)
```

`isActiveStatus` deliberately uses exact-match (not `.includes('active')`) because a substring match would also match "Inactive" — this bit would silently misclassify an Inactive-status asset as requiring an assigned user.

### Assignment rules (drawer + save)

- Status dropdown `onChange` calls `updateAssignmentState()`, which: disables + visually dims the assigned-user control and force-clears any selection when `isClientStockOrEnRoute` is true; shows a "requires an assigned user" hint when `isActiveStatus` is true; otherwise leaves the control enabled with no hint.
- `_handleSaveAsset` re-derives `clears` from the **currently selected** status (not the asset's original status) and builds `users` accordingly — `[]` if clearing, `[cleanUserForHalo(selectedUser, asset)]` if a user is selected, `[]` if not. Blocks the save (toast warning, no workflow call) if the selected status is Active and no user is selected.
- `cleanUserForHalo(user, asset)` picks exactly the 10 fields the Update Asset workflow's example payload uses (`id, name, site_id, site_id_int, site_name, client_name, use, key, table, client_id`), falling back to the **asset's own** site/client context for any field missing from a slimmer user record. This makes the app tolerant of either documented `GET_CLIENT_USERS` shape (the full Halo contact record, or a simplified `{id,name,email,active}` shape) without needing to know in advance which one a given customer's workflow returns.
- Users are never free-text: the assigned-user field is `RewstDOM.createAutocomplete(visibleUsers, ...)` and `draft.selectedUser` is only ever set via its `onSelect` callback (a full item from `AssetState.users`) or cleared to `null` — there's no code path that writes arbitrary typed text into the payload.
- On open, the drawer tries to pre-select the currently assigned user by matching `asset.username` (a display-name string — `GET_CLIENT_ASSETS` doesn't return the assigned user's id) against `userDisplayName(u)` for each user, case-insensitive. If no match is found but `asset.username` is set, a hint explains the mismatch instead of silently leaving the field blank with no explanation.

### Table + grouping

`buildAssetTable(assets, opts)` is a single shared builder called both for the flat view and once per bucket when grouping is active — same columns/transforms/sort either time, just a different pagination size (25 flat, 10 per group) and a different row subset. `createTable`'s own search/filter UI is disabled (`searchable: false`, no `filters` option) — search and status/type/site/assignee filtering are both handled at the page level (`AssetState.search` + `AssetState.filters`, applied by `getFilteredAssets()`) so the same query and filter selections apply consistently whether the view is flat or grouped. Row → detail drawer wiring follows the roadmap.js convention: `transforms` render a `data-open-asset="{id}"` attribute on the asset-name button and on a trailing chevron action button, and one delegated `click` listener on the table container (added after each `createTable()` call, since the library has no built-in row-click option) looks the asset back up in `AssetState.assets` by id.

### Filters — "Assigned To" is who, not just whether

The Filters drawer has four `RewstDOM.createMultiSelect` fields: Status, Type, Site, and **Assigned To**. `Assigned To`'s option list is `['Unassigned', ...every distinct asset.username currently in the data]` — it replaced an earlier plain Assigned/Unassigned toggle so a tech can filter down to a specific person's assigned assets ("show me everything on Jane's desk") in the same control that also isolates unassigned stock. `getFilteredAssets()` matches on `a.username || 'Unassigned'` against `AssetState.filters.assignedTo`; leaving the filter untouched (empty Set) shows assets regardless of assignee, same convention as the other three filters. The option list is rebuilt from `AssetState.assets` every time the drawer opens, so newly-assigned names show up without any extra wiring.

Grouping (`AssetState.groupBy`: `none`/`status`/`type`/`site`) buckets the *already filtered* asset list, not the full list. Status grouping pre-seeds every known status (sorted by `sequence`) as an empty bucket before filling them, plus an "Unknown Status" catch-all for any `status_id` that didn't resolve — mirrors the roadmap kanban's "pre-seed known buckets" pattern. Type/site grouping use `_bucketBy()`, a generic helper that groups by an arbitrary key function and sorts buckets alphabetically with an open-ended catch-all label (`'Uncategorized'`/`'Unassigned Site'`) always sorted last; unlike the status buckets, empty type/site buckets are never rendered (open-ended value sets, so there's no fixed list to pre-seed).

### Metrics

Five `RewstDOM.createMetricCard` tiles (`Total Assets`, `Active`, `Client Stock`, `Assigned`, `Broken / Missing`) computed from the **full**, unfiltered `AssetState.assets` — same "metrics are stable KPIs independent of the current view filter" convention as the roadmap's hero tiles. `Assigned` counts by `asset.username` truthiness (not by status), so it's independent of the Active/Client-Stock status predicates. All five use `cardClass: 'card-accent-{color}'` per the accent-border gotcha (see "CSS Specificity: Accent Metric Cards" above).

### Customer Picker — multi-customer admin tool, not a per-customer deployment

This app is deployed **once**, at Acme's top level — it is not pasted separately into each customer's org like the roadmap/portal apps. A Acme employee opens the one shared app, picks a single managed customer, and only then does any HaloPSA data load. `registerPage('assets', ...)` now renders `renderCustomerPicker()` first instead of going straight to `renderShell()`/`loadAll()`.

- `renderCustomerPicker()` calls `rewst.getManagedOrganizations()` (no args → defaults to `this.orgId`, i.e. Acme's own org) and renders the result through `RewstDOM.createAutocomplete` so a tech can type-ahead to the right customer instead of scrolling a long list.
- `selectCustomer(org)` stores the choice in `AssetState.selectedOrg`, resets every customer-scoped piece of state (`statuses`, `assets`, `users`, `search`, `groupBy`, all seven `filters` Sets, the users-fallback flags) so nothing from a previously viewed customer leaks into the next one, then calls `renderShell()` + `loadAll()`.
- The header's Refresh / Filters / **Switch Customer** buttons live in the static template (`it-asset-manager-template.html`), outside the `container` that `renderShell()`/`renderCustomerPicker()` rewrite — so their click listeners are bound exactly **once** in the BOOT section, and `selectCustomer()`/the Switch Customer handler only toggle a `hidden` class on them. (Binding inside `selectCustomer()` itself would double up listeners on every customer switch.) All three start hidden; Switch Customer only appears once a customer is selected, and Refresh/Filters reappear at the same time.
- Clicking Switch Customer clears `AssetState.selectedOrg`, re-hides the three header buttons, and calls `renderCustomerPicker()` again — same reset semantics as first load.

### Why workflow calls resolve the trigger explicitly instead of using `runWorkflowSmart`

All four workflows (`GET_ASSET_STATUSES`, `GET_CLIENT_ASSETS`, `GET_CLIENT_USERS`, `UPDATE_ASSET`) are built on an **Always Pass / generic trigger** with no declared input schema, and one `orgInstance` per managed customer. Confirmed live in Rewst's own Test UI: picking a customer there selects *which org's trigger instance* to simulate — it is not a workflow input field, so there is no `customer_id`-style parameter to pass.

`rewst.runWorkflowSmart(workflowId)` auto-selects "the first enabled trigger with an org instance matching **the logged-in org**" — for this app that's always Acme itself, never the customer being managed, so it would silently run every workflow against the wrong (or a nonexistent) org context.

Fix: `runWorkflowForOrg(workflowId, orgId, inputData, options)` in `pages/it-asset-manager.js` — calls `rewst.getWorkflowTriggers(workflowId)`, finds the first enabled trigger with an `orgInstances` entry matching the **selected customer's** `orgId`, then calls `rewst.runWorkflowWithTrigger(instance.id, trigger.id, inputData, options)`. This is the exact same resolution pattern `pages/it-troubleshooting.js`'s `askBrain()` uses for its second, app-facing trigger — generalized here to resolve per-*customer* rather than per-*app*. Every call site (`loadAll()`'s three parallel fetches, `refreshAssetsOnly()`, `_handleSaveAsset()`'s Update Asset call) passes `AssetState.selectedOrg.id` as the `orgId`. If a customer hasn't been activated on one of these triggers yet, the error surfaces through the existing toast/error-state paths rather than silently hitting the wrong org.

### Empty-on-first-load-only — execution-status-vs-output-availability race

Observed live: the **first** `loadAll()` after picking a customer can come back with an empty Get Client Users result (the "no recognizable user records" warning) even though Rewst's own execution history shows that exact run succeeded. Reloading and picking the *same* customer again immediately works. Nothing about the input changes between the two attempts — this points at an eventual-consistency gap on Rewst's side between an execution's `status` flipping to `COMPLETED`/`SUCCESS` and its `conductor.output` payload actually being queryable. `_waitForCompletion()` in `zip-graphql-js-lib-v2-optimized.js` returns as soon as it sees a terminal status and immediately re-fetches with `includeOutput: true` — there's no grace period between "status says done" and "output is readable," and this only surfaced now because `runWorkflowWithTrigger` had never previously been used to run a workflow scoped to an org *other than* `this.orgId` (every prior use — `runWorkflowSmart`'s fallback path, `askBrain()` in it-troubleshooting.js — happened to target the logged-in org's own instance).

Fix is app-level, not a library change (the library function is used everywhere and a blanket delay would tax every app for one app's race): `runWorkflowForOrgRetryingEmpty(workflowId, orgId, isEmptyFn, {retries, delayMs})` in `pages/it-asset-manager.js` wraps `runWorkflowForOrg` — if the result looks empty per `isEmptyFn`, it waits (default 1800ms) and retries once before giving up. All three `loadAll()` fetches (statuses, assets, users) go through this wrapper now. The Get Client Users `isEmptyFn` treats the result as empty only if **both** `halo_users_result.users` AND the `options` fallback are empty — so it doesn't retry pointlessly in the (expected, already-handled) case where a workflow's Output only ever maps `options`.

### Bigger bug found right after: every customer loaded Acme's own data — `id` alone doesn't set execution context, `orgId` does

Once the empty-on-first-load issue above was patched, the picker itself worked (correct customer name shown, no errors) but **every** customer showed the exact same assets — Acme's own. Root cause was in the shared library, not this app's code: `_executeWithTrigger()` in `zip-graphql-js-lib-v2-optimized.js` builds the `testWorkflowTrigger` mutation's `triggerInstance` input as:

```js
triggerInstance: {
  id: triggerInstanceId,              // correctly resolved to the SELECTED customer's instance
  orgId: this.orgId,                  // hardcoded to the LOGGED-IN org (Acme) — always
  organization: { id: this.orgId, name: 'Current Org' },  // same
  trigger: { id: triggerId, vars: [], orgId: this.orgId } // same
}
```

Every prior caller of `runWorkflowWithTrigger` (`runWorkflowSmart`'s fallback path, `askBrain()` in `pages/it-troubleshooting.js`) only ever resolved a trigger instance belonging to `this.orgId` in the first place, so this hardcoding was always accidentally correct — nothing ever exercised the case where `id` pointed at one org while `orgId`/`organization` claimed another. The Asset Manager's customer picker is the first caller to genuinely need those to differ, and it turns out the backend uses `orgId`/`organization` — not just `id` — to determine which org's execution context (credentials, org-scoped variables, etc.) the workflow actually runs under. Same issue existed one level up in the polling path: `getExecutionStatus()`'s `workflowExecution(where: {orgId: $orgId, id: $id})` query also hardcoded `orgId: this.orgId`.

Fix: threaded an optional `orgId` parameter all the way down the call chain, defaulting to `this.orgId` everywhere so every existing call site is untouched:

- `runWorkflowWithTrigger(triggerInstanceId, triggerId, inputData, options)` now reads `options.orgId` and passes it to both `_executeWithTrigger` and `_waitForCompletion`.
- `_executeWithTrigger(triggerInstanceId, triggerId, input, orgId)` uses `orgId || this.orgId` for the mutation's `orgId`/`organization.id`/`trigger.orgId` fields.
- `_waitForCompletion(executionId, onProgress, orgId)` and `getExecutionStatus(executionId, includeOutput, includeTriggerInfo, orgId)` thread the same override through the polling/output-fetch queries.
- `runWorkflowForOrg()` in `pages/it-asset-manager.js` now calls `rewst.runWorkflowWithTrigger(instance.id, trigger.id, inputData, { ...options, orgId })` — the one call site in this app that actually needs cross-org execution.

Any future app that needs to run a workflow against a managed customer's trigger instance (not just the logged-in org's own) must pass `orgId` through `options` the same way — `id` alone silently executes against the logged-in org.

### Status dropdown pre-selecting nothing — status_id round-trips as lookupid, not id

Confirmed live: the asset detail drawer's Status dropdown showed the "Select status" placeholder instead of the asset's actual current status, for an asset that unambiguously has a real, known status (its table row shows the correct badge). Root cause: `statusOptions` was built as `AssetState.sortedStatuses.map(s => ({ value: String(s.id), ... }))` and `defaultValue` was `String(asset.status_id)` — but Halo's `asset.status_id` field doesn't reliably reference a status's `id`; on at least some statuses it's actually the `lookupid`. `buildStatusIndex()` already double-keys `AssetState.statusById` by both `id` and `lookupid` for exactly this reason (see "Status handling" above) — `statusNameFor()` and the table badges go through that index and were never wrong. The status *dropdown* was the one place still comparing raw `asset.status_id` against `s.id`-only option values, so it silently failed to match.

Fixed with a new single-source-of-truth helper, `_statusValueFor(s)` — returns `String(s.lookupid != null ? s.lookupid : s.id)`. Both `statusOptions`' `value` and the resolved `defaultValue` (via `AssetState.statusById[asset.status_id]` → `_statusValueFor(currentStatus)`) now go through it, so they're guaranteed to be in the same value space. This also fixes a latent save-side bug: previously, if a tech changed the status via the dropdown, `draft.status_id` would end up holding an `s.id`-style value even when Halo's own round-trip convention for that field is `lookupid` — silently saving a different status than intended. Now `onChange` hands back a value in the same space `asset.status_id` came in as, so the round trip stays consistent whether the status was left alone or changed.

## Customer Portal + Admin — Cross-org form and variable access patterns

Confirmed live against a real customer deployment. Key findings that affect any future multi-org portal built on this stack.

### Rewst GraphQL API — what works from a customer session vs MSP session

These query shapes were tested and confirmed:

- `orgVariables(orgId, name)` — **NOT a valid query.** Rewst's API doesn't accept `orgId` or `name` as arguments on `orgVariables`. The error is `Unknown argument "orgId" on field "Query.orgVariables"`. Only `order` is accepted. This breaks the primary path in `getOrgVariablesWithOrgByName` every time — it always falls through to the `visibleOrgVariables` scan.
- `visibleOrgVariables(visibleForOrgId: X)` from **MSP session** — returns all variables visible to/from org X, including variables created on X by the MSP admin. Works correctly for the admin app's LIVE badge check and config load.
- `visibleOrgVariables(visibleForOrgId: X)` from **customer session (X's own session)** — returns variables cascaded *down from parent orgs*, not variables created directly on the customer org. A `customer_portal_config` written by the MSP admin with `orgId: customerOrgId` DOES appear here (because the MSP created it and it's visible to the customer from above), so `getOrgVariable` works for the customer portal.
- `orgVariables` (no args) from customer session — returns **zero results** in practice. Do not rely on this.
- `forms(where: {orgId: customerOrgId})` — returns only forms *owned by* the customer org. MSP-level forms (the common case) are not returned.
- `form(where: {id: X}, orgContextId: customerOrgId)` — also returns null for MSP-level forms when called from a customer session. The customer session cannot read MSP form schemas via GraphQL even if the customer can submit the form via the direct URL.

### getOrgVariable in v3 lib

`getOrgVariable(name)` was updated to:
1. Try `orgVariables` (no args) first — proved to return empty in practice, but kept as future-proofing
2. Fall back to `visibleOrgVariables(visibleForOrgId, limit:5000)` filtered by name — this is what actually works for reading the customer portal config from the customer session

### Customer Portal — catalog and form rendering

Because MSP-level form schemas aren't readable via GraphQL from a customer session:

- **Catalog**: Forms are built directly from the `customer_portal_config` without requiring `_getForm` to succeed. A stub `_formObj` (with `_stub: true`) is created from config metadata (label, description, icon, category) if the schema can't be fetched. This guarantees all configured forms appear in the catalog.
- **Form rendering**: `openForm()` first tries `RewstDOM.createForm()` (inline custom renderer). If the form is a stub or `createForm` throws, it falls back to an `<iframe>` pointing to Rewst's hosted form URL (`rewst._buildFormLink(formId)`). The hosted URL works correctly for submission regardless of whether the form is MSP-level — same as the direct form link.
  - **Caveat found later, on the Internal Form Portal:** that "works correctly" was only ever verified from a genuine customer session. `_buildFormLink`'s route opens the Rewst form BUILDER instead of the fillable form for any viewer with platform write access — which a real external customer never has, but any internal/MSP staff member does (App Builder pages run inside their own authenticated Rewst session). If Customer Portal or Customer Portal Admin is ever opened by internal staff for testing rather than an actual customer, expect the same builder-view bug. **There is no clean fix for that case** — `_buildFormSubmissionLink` (Rewst's "dynamic form link") was tried as a replacement and is *also* broken for an internal viewer, for a different reason: it resolves the org from the viewer's own login, not from any id passed in, so an internal tester would land on their own org's (probably nonexistent) instance rather than the customer's. Testing Customer Portal/Admin as internal staff essentially requires either a real customer-org login, or accepting the builder-view redirect as a known limitation of using this app builder as an internal tester.

### Diagnostic pattern for multi-org variable access issues

Add a temporary debug bar in the boot sequence:
```js
const _ownR  = await rewst._graphql('dbgOwnVars', `query { orgVariables { id name } }`, {}).catch(() => null);
const _visR  = await rewst._graphql('dbgVisVars', `query Q($id:ID!){ visibleOrgVariables(visibleForOrgId:$id,limit:200){ id name } }`, { id: rewst.orgId }).catch(() => null);
const _cfgRaw = await rewst.getOrgVariable('customer_portal_config').catch(e => `ERR:${e.message}`);
// log orgId, ownVars count, visVars count + hasConfig, getOrgVariable result
```
This immediately tells you which query paths are finding what, without guessing.

## Internal Form Portal — and gotchas for any future form-portal app

`internal-form-portal-template.html` + `pages/internal-form-portal.js`, compiled to `dist/internal-form-portal-compiled.html`. Sidebar-less layout: org picker → flat searchable list of forms (no Onboard/Offboard/Groups grouping, unlike the MSP portal it was cloned from) → inline form via `RewstDOM.createForm()`. Everything below was learned the hard way, across several wrong turns, specifically so the next form-portal app doesn't have to relearn it.

### Rewst forms can contain raw Jinja — and there is no way to resolve it client-side

Rewst's Form Builder lets a field's default value, a field's/form's description, or a condition's `requiredValue` be raw Jinja referencing org context — `{{ ORG.ATTRIBUTES.id }}`, `{{ ORG.VARIABLES.primary_identity_provider }}`, `{{ (CTX.field_1 == "x") and (CTX.field_2 != "y") }}`, etc. (docs.rewst.help "Conditional fields" → "Jinja for field conditions in forms", and "Build a form with Rewst's Form Builder" → Text/Markdown field notes). Rewst's own hosted form page resolves this server-side before the browser ever sees it. The GraphQL `form` query this app (and every other form-portal app) reads from returns it **raw** — `RewstDOM.createForm()` has no Jinja interpreter and reimplementing one (org attribute/variable resolution plus boolean-expression evaluation) is out of scope.

`formUsesJinjaTemplating(form)` in `pages/internal-form-portal.js` detects this (scans `form.description`, and each field's `schema.default`/`schema.description`/`schema.text`, and each condition's `requiredValue`/`actionValue`, for the Jinja delimiter — built via string concatenation, never a literal `{{`, per the Jinja2/HTML-component gotcha above). When detected, the form still renders inline (see next section for why) but shows a small non-blocking "this form has dynamic Rewst content" note instead of pretending everything will resolve correctly.

### Unresolved Jinja isn't just a display gap — it can fail the whole submission (partially fixed)

The paragraph above undersold the impact for a while: "the field will show the raw placeholder text" sounds cosmetic. Confirmed live on the "[Acme] Global Group Management" form that it isn't. A full submission-payload dump (added as a temporary diagnostic, same pattern as the schema.hidden/datetime-local investigations) showed `rewst_org_id` and `primary_identity_provider` — two fields marked `schema.hidden: true` with Jinja defaults — going out in the submitted payload as the literal, unresolved placeholder text, not real values. Rewst's backend validates those specific fields (a real org id GUID; one of six enum strings for the IDP field) and rejects the placeholder text with `GraphQL error: ... "This form submission contains invalid inputs" ... BAD_REQUEST`. This is also the same root cause behind an earlier live finding: a `debugWorkflow()` trace on this form's `evaluate_idp` task showed `Determined IDP to be: invalid_idp` — one symptom (workflow-side enum validation) and one symptom (GraphQL-side submission validation) tracing back to the same unresolved field.

Rather than build a general Jinja interpreter (still correctly out of scope — arbitrary org-attribute paths and boolean CTX expressions aren't worth reimplementing), `createForm()` in `src/rewst-dom-builder.js` now resolves exactly two well-known, extremely common expression shapes, mutating `field.schema.default` in place immediately after `sortedFields` is computed and before any DOM is built (so both the `formValues` seed and every field-type case's `input.value = schema.default` — including the submission-payload read path, which reads the live DOM element's `.value`, not `formValues` — pick up the resolved value automatically):

- An `ORG.ATTRIBUTES.id` reference resolves to `rewstApp.orgId` — already known, no API call needed.
- An `ORG.VARIABLES.<name>` reference resolves via `await rewstApp.getOrgVariable(name)`.

Any other Jinja expression (CTX boolean conditions, other `ORG.ATTRIBUTES.*` paths, etc.) is left untouched — same accepted-gap status as before, still surfaced via `formUsesJinjaTemplating`'s note. If `getOrgVariable` returns `null` (variable not found) or throws, the field is left as the original unresolved placeholder and a console warning is logged — this can still fail submission the same way it did before, but at least surfaces which variable is missing rather than silently swallowing the problem.

**Near-miss while writing this fix, worth flagging explicitly:** the first version of this fix's own explanatory code comments spelled out the two Jinja shapes using literal `{{ ... }}` text (e.g. writing `{{ ORG.ATTRIBUTES.id }}` directly in a `//` comment to explain what the code does) — exactly the mistake the Jinja2/HTML-component gotcha at the top of this file warns about. `node build.js`'s output looked clean (12/12 builds succeeded — that check only validates the marker-replacement mechanics, not comment content), but a manual sweep of `dist/*.html` for literal `{{`/`{%` found 4 occurrences in **every single compiled portal**, since `rewst-dom-builder.js` is a shared lib. Caught before shipping only because sweeping `dist/*.html` for literal `{{`/`{%` after every rebuild has been standard practice throughout this session — it is not automated the way the boot-overlay-newline check is. **Any time source code needs to explain a Jinja pattern in a comment, describe it in prose ("an ORG.ATTRIBUTES.id reference") rather than spelling out the literal delimited syntax — even in a comment, even once.**

**Confirmed live** on the "[Acme] Global Group Management" form: a full submission-payload dump showed `rewst_org_id` resolving to the real org GUID and `primary_identity_provider` resolving to `M365_Only` (a real enum value, not placeholder text), and the submission succeeded with the workflow running. The temporary diagnostic (`[RewstDOM] Submission payload diagnostic for form ...`) that produced that dump has been removed now that the fix is confirmed — same "ship the log, delete it once confirmed" convention as the `schema.hidden`/`datetime-local` investigations.

### Do NOT try to fix Jinja (or org-targeting) by iframing Rewst's hosted form page

This was tried twice in this app and reverted both times — worth being explicit about why so it doesn't get tried a third time, here or in a new app:

1. `rewst._buildFormLink(formId)` → `/organizations/{orgId}/forms/{formId}`. This is the Rewst form **builder/editor** route. It happens to show something fillable to a viewer with no Rewst platform write access (a genuine external customer), which is why it looked correct when Customer Portal's iframe fallback was tested — but every internal/MSP staff member has write access (App Builder pages run inside their own real Rewst session), so the same URL opens the drag-and-drop field editor for them instead. Confirmed live via screenshot.
2. `rewst._buildFormSubmissionLink(triggerInstanceId)` → `/form/{triggerInstanceId}` (Rewst's "dynamic form link"). Built as the fix for #1, on the theory that the org-scoped trigger-instance id would pin the org. Also disproven live: this route resolves the org from the **logged-in viewer's own org membership**, not from the id in the URL — an internal engineer logged in as "Rewst Staff" got `Could not find form with trigger ID ... for "Rewst Staff"` regardless of which customer's instance id was passed.

**Conclusion:** there is no known Rewst URL that lets a viewer submit a form "as" an org other than their own logged-in org. For any app where the viewer (internal/MSP staff) needs to act on behalf of a *different*, explicitly-selected org, `RewstDOM.createForm()` driven by `rewst.orgId` (mutated to the target org via the org picker) is the only mechanism in this codebase that respects that selection. Both `_buildFormLink` and `_buildFormSubmissionLink` remain in the shared libs with loud warning comments — they're fine for Customer Portal's use case (viewer's own org IS the target org) but wrong for Internal Form Portal's, Customer Portal Admin's, or HaloPSA Asset Manager's (viewer acts on behalf of a different, picked org).

### Static "hidden" fields — schema key confirmed (`schema.hidden`); its MEANING was initially misread

Independent of the conditional show/hide system, Rewst's Form Builder can mark an individual field "Hidden." Confirmed live via a full field dump: the schema key is `schema.hidden` (boolean). `evaluateFieldConditions()` in both graphql libs still checks several other plausible names defensively (`schema.isHidden`, `schema.hideField`, `schema.fieldVisibility === 'hidden'`, `schema.visibility === 'hidden'`, `schema.display === 'hidden'`, `field.hidden`, `field.isHidden`) as harmless no-ops, but `schema.hidden` is the one that's real.

**What this flag actually means was initially misread** — see "`schema.hidden` is a default/fallback state, NOT a permanent override" below for the full story and fix. Short version: `hidden: true` is a field's default/pre-condition state, not an unconditional override — a field can be `hidden: true` *and* have a Show condition that reveals it, and the condition should win. Only treat a field as genuinely permanently hidden when it has `hidden: true` **and** zero conditions.

### Markdown rendering gaps found via real form content

`_markdownToHtml()` in `src/rewst-dom-builder.js` (used for form/field descriptions and static `TEXT` fields) had several gaps found from real customer form content, all now fixed:
- A literal two-character `\` + `n` text sequence (not an actual newline control character) was rendering as visible `\n` on screen. Some Rewst-authored description content apparently comes through this way rather than as a real newline. Normalized via a regex built through string concatenation (`'\\' + 'n'`) before the real-newline handling runs.
- `---`/`***`/`___` horizontal rules (3+ repeated characters alone on a line) had no handling at all and rendered as literal dashes. Added as an `<hr>` replace.
- Docusaurus-style admonition blocks (`:::tip ... :::`, also `note`/`info`/`warning`/`caution`/`danger`) — Rewst's Text/Markdown field editor supports these and renders them as styled callouts on the direct link. Had no handling at all; showed as literal `:::tip` text. First fix used a single regex requiring an explicit closing `:::` line and *looked* correct but never actually matched real content — Rewst commonly emits these with no closing marker at all (a tip is often the entire rest of its own field). Replaced with a line-scan (`_markdownToHtml` now does a manual pass before its regex chain) that treats "the next `:::` line (bare closer or another admonition's own opener) or end of text" as the end of a block. First cut of *that* also had a bug: the inner loop stopped at any line starting with `:::`, including a second block's own opener, which got misread as the first block's closer and merged two back-to-back tips into one. Fixed by only consuming the stop-line when it's a bare closer (`^:::\s*$`), leaving a fresh opener for the outer loop.
- A trailing backslash at the end of a line — a hard-line-break marker some markdown flavors support (similar to CommonMark's two-trailing-spaces convention) — had no handling and rendered as a literal visible `\` sitting on its own line. Confirmed live: a Tip callout's field content ended in a line that was just `\`, which showed up right below the styled callout box. Since every real newline already becomes a `<br>` in this renderer, the marker itself is redundant here — stripped via `text.replace(/\\(\r?\n)/g, '$1').replace(/\\$/, '')` right after the backslash-n normalization, before the admonition line-scan runs.

If a future form portal shows more raw-looking text that should have been formatted, suspect `_markdownToHtml` first — it's a hand-rolled, intentionally minimal markdown subset (headers, bold, italic, line breaks, hr, admonitions), not a full markdown/Jinja renderer.

### Static TEXT/Markdown fields ignoring their own Field Conditions

Reported live: two `:::tip` callout fields, each configured in Rewst's Form Builder with a Field Condition (`Show` when a specific dropdown/radio field equals a given value), stayed visible unconditionally in the portal regardless of the dependent field's value — while the *same* conditions worked correctly on non-Text fields.

Root cause: `updateFieldVisibility()` in `src/rewst-dom-builder.js` opened with `if (!field.schema?.name) return;`, skipping the rest of the function — including the `evaluateFieldConditions()` call — for any field with no `schema.name`. Static TEXT/Markdown fields don't collect input and therefore have no `name` (per Rewst's own field-type docs: "With the exception of the Text/Markdown field... all other fields... contain a field name"). So every conditional TEXT field was silently exempted from ever being hidden, while everything else in the function (the `fieldWrappers.get(field.id)` lookup, the `field.type !== 'TEXT'` guard already present on the required-status update) never actually needed `schema.name` in the first place. Fixed by changing the guard to `if (!field.id) return;`.

This is a good reminder that Rewst's "Field Conditions" apply to **any** field type, not just input-collecting ones — don't assume a static/presentational field type is exempt from the conditional-visibility system when debugging "conditions aren't respected."

### Option generators (enumSourceWorkflow) failing only in the portal, never on the direct link

Reported live: every dropdown backed by an option-generator workflow showed "Couldn't load options," with the underlying error being `Workflow execution failed. The workflow has no triggers configured...` — even though the workflow's trigger was confirmed **enabled** (screenshotted Trigger Configuration table) and the same form's direct Rewst link loaded the exact same dropdown's options fine.

Root cause: `RewstDOM.createForm()`'s option-generator loader calls `rewstApp.runWorkflowSmart(workflowConfig.id, workflowInput)` for any `DROPDOWN`/`SELECT`/`MULTISELECT` field with `schema.enumSourceWorkflow`. `runWorkflowSmart()` internally calls `getWorkflowTriggers(workflowId)`, whose GraphQL query is `triggers(where: {workflowId, orgId: this.orgId})` — scoped to whatever org **owns the trigger record**, not just any org with an activated instance of it. Internal Form Portal's `selectOrg()` mutates `rewstApp.orgId` to the **selected customer org** for the duration of the form (needed for form-schema fetching, submission, etc.) — but the workflow/trigger itself is typically owned by the **parent** org. Querying triggers scoped to the child org therefore returns zero results for a workflow that has a perfectly enabled trigger, one level up. Same underlying bug class as HaloPSA Asset Manager's "every customer loaded Acme's own data" fix above — an org-context value gets reused for two purposes (here: trigger *ownership* lookup vs. org-instance *matching*/execution) that need to differ once a single session acts across more than one org.

Fix: `getWorkflowTriggers(workflowId, orgId = null)` in both graphql libs now accepts an optional org override for the lookup query (defaults to `this.orgId` — every existing caller unaffected). `runWorkflowSmart(workflowId, inputData, options)` reads a new `options.triggerLookupOrgId` and passes it through to that call, while still using `this.orgId`/`options.orgId` (unchanged) for org-instance matching and the actual execution — the two concerns are now independently overridable. `RewstDOM.createForm(formId, options)` accepts the same `triggerLookupOrgId` option and threads it into every `enumSourceWorkflow` `runWorkflowSmart()` call for `DROPDOWN`/`SELECT`/`MULTISELECT`. `pages/internal-form-portal.js` passes `triggerLookupOrgId: parentOrg.id` (the org captured once at boot, before any org selection) when calling `createForm()`. Every other portal leaves this option unset and gets identical behavior to before, since none of them mutate `rewstApp.orgId` away from the logged-in org the way Internal Form Portal's picker does.

If a field's visibility condition depends on a dropdown whose options never loaded (this bug), the field will look like a broken conditional too, even though `evaluateFieldConditions` itself is working correctly — the condition just never has a value to match against. Rule out this option-generator bug before assuming a second, separate conditional-visibility bug.

### `schema.hidden` is a default/fallback state, NOT a permanent override — it does not disable Conditions

Reported live on a real customer form (Internal Form Portal, "[Acme] User Removal Form — Engineer Form"): dropdown-conditional info boxes (four `:::tip`/`:::warning`/`:::note` callouts, each meant to show only for one specific "Removal Option" dropdown value) all stayed hidden regardless of the dropdown's value, and checkbox-conditional reveal fields ("Set Out of Office Message" → a text box; "OneDrive Access" → options) never appeared no matter what was checked.

Root cause, confirmed via a full field-by-field condition dump captured live from the running form: **every** conditionally-revealed field in that form — the four Tip/Warning/Note callouts, `internal_out_of_office`/`external_out_of_office` (revealed by the out-of-office checkbox), `onedrive_access_to_user` (revealed by the OneDrive checkbox), `telephony_change_info` — had `schema.hidden: true` **and** a real Show condition attached at the same time. `evaluateFieldConditions()` (added earlier this session, see the "static hidden fields" fix above) treated `hidden === true` as an unconditional "always invisible, don't even look at conditions" flag — which is what the original defensive guess assumed a Jinja-populated, permanently-hidden field would look like. That assumption was wrong for this shape of field: Rewst's Form Builder actually uses the Hidden toggle as the field's **default, pre-condition** state — hidden until a Show condition says otherwise — not a hard override that Conditions can never win against. The only fields that are *genuinely* meant to stay permanently hidden (`rewst_org_id`, `primary_identity_provider` — Jinja-populated org-context fields) had `hidden: true` and **zero** conditions.

Fix, in `evaluateFieldConditions()` (both graphql libs): only short-circuit to `visible: false` when `hidden === true` AND the field has no conditions at all. When conditions exist, skip the hidden check entirely and let the normal show/hide loop decide — it already produces the correct result for both the met and not-met cases without needing the hidden flag's input.

A second, compounding bug on the *same* dump: several of the dropdown-driven conditions had `requiredValue` stored as the **full selected-option object** — e.g. `{"label":"Action 1 - Remove User, Remove Mailbox","value":"action_1"}` — not just the plain string `"action_1"`. The custom `DROPDOWN`/`SELECT` widget in `RewstDOM.createForm()` only ever stores `option.value` (a plain string) in `formValues`, so comparing that string against `String(fullOptionObject)` collapsed every possible dropdown value to the same `"[object Object]"` — these conditions could never be met no matter which option was actually selected. Fixed in `normalizeConditionValue()`: when the value being normalized is an object with a `.value` property, compare against `.value` instead of stringifying the whole object.

A third, independent bug found in the same investigation: `RewstDOM.createForm()`'s static TEXT/Markdown handling (`if (field.type === 'TEXT' && schema.static) { ...; continue; }`) appended the rendered div to the form and `continue`d **before** ever calling `fieldWrappers.set(field.id, ...)`. Since `updateFieldVisibility()` looks up `fieldWrappers.get(field.id)` and returns immediately if it's not found, every static TEXT field's Conditions were silently never evaluated at all — the field just rendered unconditionally, permanently, no matter what its Show/Hide condition said. This is a *third*, independent reason a Tip/Warning/Note callout can "ignore" its own condition, on top of the two above — all three had to be fixed together before the dropdown-conditional callouts actually worked. Fixed by registering the static text div in `fieldWrappers` right before the `continue` (safe: `updateFieldVisibility()` already guards `field.type !== 'TEXT'` before touching `.required`, so there's no separate input to worry about).

**Diagnostic pattern that found all three**: a temporary console dump (added directly in `renderOpenForm()` and inside `updateFieldVisibility()`) printing, for every field with either `schema.hidden` truthy or `conditions.length > 0`: the field's resolved source-field name, its live current value, and the condition's `requiredValue` — plus a live per-recalculation line showing `evaluation.visible` on every checkbox/dropdown change. Comparing what the dump actually printed against what was *assumed* (three wrong guesses in a row, each disproven by the real data) was faster than reasoning about the code in isolation. If a future form-portal bug looks like "conditions aren't respected," reach for this kind of live dump before re-guessing — this codebase's history is three consecutive wrong assumptions about how Rewst's condition/hidden system works, each only resolved by looking at real field data from a real form.

### Tag-based catalog grouping (Production / UAT / Dev) + Customer-Facing hiding

Requested live by the business owner: group the flat form catalog into three labeled sections by Rewst tag (`Acme - In Prod`, `Acme - In UAT`, `Acme - In Dev`), permanently hide any form tagged `Customer Facing`, and — as an explicit design choice rather than an accident — forms with **none** of the three stage tags don't show up anywhere in the catalog at all (no "untagged" catch-all section). This mirrors the "opt-in visibility" philosophy already used for Focus Portal's locked-default state: a form only becomes visible in this portal once someone deliberately tags it for a stage.

Implementation, all in `pages/internal-form-portal.js`:

- `TAG_STAGE_PROD` / `TAG_STAGE_UAT` / `TAG_STAGE_DEV` / `TAG_CUSTOMER_FACING` — the exact tag name strings, matched case-sensitively against `tag.name`. `STAGE_GROUPS` pairs each stage tag with a `key` and display `label` (Production/UAT/Dev) in display order.
- `formTagNames(form)` — flattens `form.tags` (array of `{id, name, color}`) to a plain array of names, defensively handling a missing/null `tags` array.
- `isCustomerFacing(form)` — `formTagNames(form).includes(TAG_CUSTOMER_FACING)`.
- `formsForOrg(orgId)` — same org-instance filtering as before, with `.filter(f => !isCustomerFacing(f))` added so Customer-Facing forms are excluded at the source; every other function that lists forms for an org goes through this one, so the hide is applied everywhere by construction rather than needing to be remembered at each call site.
- `groupedFormsForOrg(orgId)` — calls `formsForOrg`, then for each `STAGE_GROUPS` entry filters to forms whose tags include that stage's tag. A form with more than one stage tag (shouldn't normally happen, but not validated against) would appear in more than one section — accepted as a reasonable edge case rather than defended against, since Rewst's own tag system doesn't prevent it either.

**Whether the `Form` GraphQL type actually supports a `tags` field was not confirmed against the live schema before writing this** — existing tag support in this codebase (`getTags`/`setWorkflowTags` in the graphql libs) is scoped to Workflows/Templates, not Forms, so this is new ground. To handle that:

- `getAllFormsWithTags()` (new method, `zip-graphql-js-lib-v3.js` only — the only lib this portal uses) is a copy of `getAllForms()`'s query with `tags { id name color }` added to the `forms` selection set. Unlike `getAllForms()`, it does **not** swallow its own errors — if the `tags` field doesn't exist, the whole GraphQL query fails and this method throws, on purpose, so the caller can tell "tags aren't supported" apart from "forms failed to load for some other reason."
- `fetchAllFormsWithTags()` (new function, `pages/internal-form-portal.js`) calls `getAllFormsWithTags()`; on failure it logs the error, sets `formTagsSupported = false`, and falls back to plain `rewst.getAllForms()`. `loadData()` calls this instead of `rewst.getAllForms()` directly.
- `renderFormListRows()` branches on `formTagsSupported`: when true, renders the three-section grouped view (`groupedFormsForOrg`, skipping any group with zero matching forms, showing a per-section count); when false, falls straight back to the original flat, ungrouped list (`formsForOrg` directly) — so if tags turn out not to be queryable on this Rewst instance, the portal keeps working exactly as it did before this feature, just without grouping. `formRowHtml()` and `wireFormRowClicks()` were factored out of the old single `renderFormListRows()` so both the grouped and flat code paths share identical row markup and click wiring instead of duplicating it.

**Before relying on this in production**: open the portal, check the browser console for the `[Internal Form Portal] Forms-with-tags query failed...` warning. If it's present, `tags` isn't queryable on this Rewst instance the way this code assumed, and the grouping feature is silently disabled (flat list still works). If it's absent and the three sections render with the right forms in them, the schema does support it and no further action is needed.

### MULTISELECT fields could submit non-string option values — likely cause of "invalid inputs" submission errors

Reported live: submitting the "[Acme] Global Group Management" form through the portal failed with `GraphQL error: ... "This form submission contains invalid inputs" ... BAD_REQUEST`, while (per the established pattern of these bugs) the same form via Rewst's direct link presumably works.

This form uses a MULTISELECT field. The DROPDOWN/SELECT fix from earlier this session (`toOptionValue()`, coercing every option value to a string — see "Regression this introduced, now fixed" further up this file) was applied only to the DROPDOWN/SELECT case; MULTISELECT had the exact same class of gap and was never fixed, because at the time nothing had surfaced a live symptom for it. Three separate places in `createForm()`'s MULTISELECT case built option values without string coercion:

1. `const selectedValues = new Set(schema.default || [])` — seeded directly from `schema.default` with no coercion.
2. The `enumSourceWorkflow` loader — `value: item[workflowConfig.valueKey] || item.value || item` — a numeric/boolean id from the option-generator workflow's output would flow straight through.
3. The static `schema.items.enum` branch — `value: typeof opt === 'object' ? opt.value : opt` — same gap for a non-string static enum entry.

If any of these produced a non-string value, `formValues[schema.name]` (the array actually sent in the submission payload) could contain numbers/booleans instead of strings — a likely match for the Global Group Management form's option data. Fixed by hoisting `toOptionValue()` out of the DROPDOWN/SELECT-only block into shared scope (declared once, near the top of `createForm()`, right after `multiselectClearFunctions`) and applying it at all three MULTISELECT points above, plus reusing the same shared helper in DROPDOWN/SELECT (removing its now-redundant local copy). This also fixes a latent internal-consistency bug: `selectedValues.has(option.value)` and `availableOptions.find(opt => opt.value === value)` both rely on strict equality between the Set's members and `option.value` — before this fix, a coerced `option.value` (string) could fail to match an uncoerced `schema.default` seed value (e.g. number), causing a pre-selected default to silently show as unchecked in the UI even though `formValues` still held it.

**Not yet confirmed live** — the fix addresses every plausible non-string-value path in this widget, matching the shape of the already-confirmed DROPDOWN/SELECT bug, but the Global Group Management form's actual field data wasn't captured before the fix (unlike the schema.hidden investigation, which had a full live dump before the fix). If the submission error recurs after this fix ships, capture the field's schema/options live (same `debugForm()` diagnostic Rewst's own error message points to) before guessing further.

### MULTISELECT never got DROPDOWN/SELECT's "Couldn't load options" error treatment — fixed

Reported live on User Removal Form's "Shared Mailbox Access" field: the box rendered completely blank — no placeholder text, no arrow, nothing — described as "this looks like it has options but the dropdown doesn't populate." The console showed the real cause: the field's `enumSourceWorkflow` (workflow `00000000-0000-0000-0000-000000000021`) genuinely fails server-side (`Workflow failed: failed`) — the same workflow already flagged elsewhere in this file as a Rewst-side issue, not a portal bug, just surfacing on a different field here.

That failure isn't the portal bug, but the *symptom* was: MULTISELECT's `loadOptions()` catch block only ever fired a transient `showError()` toast — unlike DROPDOWN/SELECT, which has shown a persistent in-field "Couldn't load options" message (with a "Show details" toggle) for a while. MULTISELECT never got the equivalent treatment, so once the toast disappeared the box looked permanently, silently broken with zero explanation. A second, compounding gap: MULTISELECT's enumSourceWorkflow branch never called `renderTags()`/`renderDropdown()` unconditionally at creation time the way DROPDOWN/SELECT's `renderDisplay()`/`renderMenu()` always run at the end of its case block — so a field deferred to `updateFieldVisibility()`'s reveal-time loader (per the lazy-loading fix earlier in this file) rendered a truly empty `tagsContainer` (no placeholder, no arrow) for the entire gap between becoming visible and the workflow call resolving.

Fixed with the same `loadError` pattern DROPDOWN/SELECT already has: `renderTags()` shows a red "Couldn't load options" message in place of tags/placeholder when `loadError` is set, `renderDropdown()` shows the same tiered friendly-message-plus-"Show details" treatment in the menu, and the catch block sets `loadError` (with workflow id + raw reason) and re-renders instead of only toasting. An unconditional `renderTags(); renderDropdown();` call was also added right after the field's control markup is assembled (mirroring DROPDOWN/SELECT), so the box always shows a real state immediately rather than a blank one during the gap before `loadOptions()` resolves.

This is the third time a DROPDOWN/SELECT fix has needed a matching MULTISELECT fix in this codebase (see the `toOptionValue` coercion above, and the string-coercion notes elsewhere) — treat any future DROPDOWN/SELECT UX fix as needing the same check on MULTISELECT before considering it done.

### Shared Widget Behavior Contract — DROPDOWN/SELECT and MULTISELECT now share one implementation of option-generator plumbing

Chase's observation, verbatim: "I feel like we are running into similar problems on every form... dropdowns, option generators, field conditions, option filters, tips, and so on are all set to work the exact same way." The root cause wasn't different behavior per form or per portal — `createForm()` is one shared function every portal calls, so there was only ever one implementation. The drift was between **sibling widget types inside that one function**: only DROPDOWN/SELECT and MULTISELECT support `schema.enumSourceWorkflow` (option generators), and every time one got a fix, it was written as a hand-rolled copy in that widget's own case block rather than a shared helper — so the other widget kept the old, buggy behavior until its own symptom got reported separately. This happened three times in one session: the `toOptionValue()` string-coercion fix, the lazy-load-on-visibility fix, and the "Couldn't load options" error-surfacing fix all landed on DROPDOWN/SELECT first and had to be re-applied to MULTISELECT later as a second, separate bug.

Fixed by extracting the genuinely shared pieces into helpers declared once in `createForm()` (right after `buildOptionWorkflowInput`), which both widgets now call instead of maintaining their own copies:

- **`fetchWorkflowOptions(workflowConfig)`** — the entire "run or reuse the workflow execution, parse its output into a `{value,label}` array via `toOptionValue`" pipeline. No DOM work; throws on failure so callers decide how to surface it.
- **`buildLoadErrorState(error, workflowConfig)`** — builds the `{message, workflowId, reason}` object both widgets store as their local `loadError` state on a failed load.
- **`buildLoadErrorMenuBlock(loadError)`** — builds the "friendly message + Show details toggle" DOM block both widgets append to their open menu/dropdown. This was literally copy-pasted once already (MULTISELECT's error-treatment fix); now there's exactly one copy.
- **`maybeLoadOptionsNow(field, loadOptions)`** — the "load now if already visible per Field Conditions, otherwise defer to `updateFieldVisibility()`'s reveal-time trigger" gate, previously duplicated byte-for-byte in both case blocks.

Each widget's own `loadOptions()` closure is now just: call `fetchWorkflowOptions`, assign the result to its own `availableOptions`/render call the local widget-specific rendering functions (`renderDisplay`/`renderMenu` for DROPDOWN/SELECT, `renderTags`/`renderDropdown` for MULTISELECT — these stay separate since the two widgets have genuinely different DOM structures), and on failure call `buildLoadErrorState` before re-rendering. DROPDOWN/SELECT additionally keeps its own auto-select-single-option logic inline (see "A completed option-generator result can sit unselected..." above) — that behavior is specific to single-select semantics and was deliberately NOT generalized into the shared helpers, since MULTISELECT has no equivalent "exactly one answer" concept.

**Contract for any future option-bearing or conditional field type added to this codebase:** if it supports `schema.enumSourceWorkflow`, it must call `fetchWorkflowOptions`/`buildLoadErrorState`/`buildLoadErrorMenuBlock`/`maybeLoadOptionsNow` rather than re-implementing any of them — that's what makes a future fix to loading/error/visibility-gating behavior apply everywhere at once instead of needing to be remembered per widget. Field Conditions (`evaluateFieldConditions`) and the Jinja expression evaluator (`_evalJinjaExprCore`) are already single, shared implementations used by every field type via `updateFieldVisibility()` — no equivalent drift risk there. `toOptionValue()` is likewise already a single shared coercion helper both widgets call for every option value.

### Offboarding Date forced to date-only despite declaring schema.format: 'datetime-local'

User Removal Form's "Offboarding Date" (`schema.name: automation_run_date`) genuinely declares `schema.format: 'datetime-local'` (confirmed via the DATE-field diagnostic already documented in the "DATE fields — datetime-local support" section above) and was rendering with a time picker as designed. Chase explicitly asked for it to match New User Request's date-only Start Date field instead — confirmed via `AskUserQuestion` rather than assumed, since forcing a field to ignore its own declared schema is a deliberate exception, not a bug fix.

Implemented as a narrow, named override in the DATE case: `FORCE_DATE_ONLY_FIELDS = ['automation_run_date']`, checked alongside the existing `schema.format === 'datetime-local'` check before choosing `<input type="date">` vs `<input type="datetime-local">`. Scoped to this one confirmed `schema.name` — every other `datetime-local` field in this codebase (and any other portal sharing this lib) keeps its time picker exactly as declared. If another field ever needs the same override, add its `schema.name` to the same array rather than introducing a second mechanism.

### User Removal Form has no "date too far out" warning condition — not a portal bug

Reported live: no warning appeared when scheduling a User Removal more than 30 days out, unlike New User Request's confirmed-working "delay more than 29 days" callout. A full condition dump of every field on User Removal Form (captured via the existing temporary diagnostic in `createForm()`) showed no field anywhere with a Jinja date-threshold Show condition analogous to New User Request's `warning_the_selected_s` field — the Offboarding Date field (`automation_run_date`) itself has only a simple `is_scheduled == true` Show condition, and no sibling warning-text field exists at all on this form. This form was simply never built with that validation in Rewst's Form Builder — nothing for the portal to resolve, since there's no condition to fix. Would need to be added in Rewst itself (a new Warning/Text field with a Show condition, following New User Request's pattern) if Chase wants the same guardrail here.

### Native required-field validation can silently block Submit with zero output — form.noValidate is now set

Reported live: clicking Submit did nothing at all — no error toast, no console output from this app, not even the submission-payload diagnostic that logs right before `rewstApp.submitForm()` is called. That absence is the tell: `createForm()`'s submission logic lives entirely inside a `form.addEventListener('submit', ...)` handler, and the browser only ever dispatches a `<form>`'s `submit` event *after* its own native required/validity check on every native control passes. If any native input is `:invalid` (typically `required` + empty) when Submit is clicked, the browser silently cancels the click and never fires `submit` at all — our handler, and everything inside it, simply never runs.

The actual signal was a separate, unrelated-looking console warning with no stack trace into this app's code: `An invalid form control with name='...' is not focusable`, pointing at a `<input type="datetime-local">`. `updateFieldVisibility()` already clears `.required` off a native input the moment its wrapper is hidden (see the "CRITICAL: Remove required from hidden fields" comment in that function) — but this shows that fix can't be trusted to win the race against the browser's own click-time validity check in every field/condition timing shape. Rather than chase each individual edge case (async option-loading, cascading conditions, etc.) one at a time, the fix removes the whole class of bug: `form.noValidate = true` is now set when the form element is created, so the browser's native constraint validation never runs and never blocks the `submit` event from firing, full stop.

This makes `createForm()`'s own JS the *sole* enforcer of required fields — which it already had to be for `DROPDOWN`/`SELECT`/`MULTISELECT` (custom div-based widgets the browser could never see into anyway; see the `missingRequired` check at the top of the submit handler). That check is now extended to run over **every** field type, using the same `rewstApp.evaluateFieldConditions(field, formValues)` visibility/required evaluation, reading each field's current value the same way `submissionValues` collection does further down (live DOM `.value` for native inputs, `formValues[schemaName]` for the three custom widgets). `CHECKBOX`/`RADIO` are deliberately left as `isEmpty: false` (no enforcement) — native validation never enforced "required" on those either in this codebase, and this fix's scope is "don't trade a silent block for a silent skip," not "add new required-field enforcement that didn't exist before."

If a future required-field bug looks like "the field's required-ness doesn't survive a hide/show cycle," the fix is almost certainly in this manual check now, not in fighting the browser's native validation timing — `form.noValidate` means native validation is permanently out of the picture.

### DATE fields — datetime-local support (confirmed)

Reported live: the User Removal Form's schedule field only offered a date picker in the portal, while the same field on Rewst's direct form link offered both a date and a time. The DATE case in `createForm()` previously always rendered `<input type="date">` unconditionally.

First attempt was a defensive multi-key guess (mirroring the `schema.hidden` investigation) plus a temporary diagnostic `console.log` dumping every DATE field's schema. That diagnostic caught the real answer on the first live test: the User Removal Form's "Offboarding Date" field (`schema.name: automation_run_date`) came back as `{ type: 'date', format: 'datetime-local', ... }` — **`schema.format === 'datetime-local'` is the actual signal**, not `schema.type` (which stays `'date'` either way regardless of whether the field wants a time). None of the other guessed keys (`includeTime`, `dateType`, `fieldFormat`, etc.) were real — they were harmless no-ops as expected.

`createForm()`'s DATE case now checks exactly `schema.format === 'datetime-local'` and renders `<input type="datetime-local">` when true, `<input type="date">` otherwise. The diagnostic console.log has been removed. If a future DATE field needs different handling (e.g. a `format` value other than `'datetime-local'` that also implies a time), extend this one check rather than reverting to the old defensive multi-key guess — the schema shape is confirmed now.

### DATE fields reading as "an open text field" despite being correctly typed — visual affordance, not a functional bug

Reported live on the User Removal Form's "Offboarding Date" field (`automation_run_date`) — the same field already fixed and confirmed via screenshot above. A live schema dump proved it out again: `field.type: 'DATE'`, `schema.format: 'datetime-local'` — this field was never broken. The complaint was about how it *looks*: a bare `<input type="datetime-local">` renders as plain segmented placeholder text (`mm/dd/yyyy, --:-- --`) with only a small, easy-to-miss native icon — nothing about it visually signals "this is a constrained picker, not free text," even though the browser already prevents typing anything other than valid date/time segments.

The likely reason Rewst's own direct form link doesn't have this problem: its schema for this field (`freeSolo`, `labelPlacement`, `overrideOption`) is MUI-based, and MUI's date/time picker components render an obvious calendar icon with click-anywhere-to-open behavior — a materially different visual language from a bare native input.

Fix, in the DATE case in `createForm()`: keep the same real `<input type="date"|"datetime-local">` (no functional change, still fully browser-validated) but add a calendar icon via CSS `background-image` (inline SVG data URI, so no extra asset/CDN dependency) and an explicit `click` handler that calls the input's native `showPicker()` method so clicking anywhere in the field — not just the tiny built-in icon — opens the calendar/time UI. `showPicker()` is wrapped in a try/catch since it requires a user-gesture context and isn't supported in every browser; if it's unavailable the field still works exactly as before (native icon + keyboard entry). The icon is drawn as a background-image specifically so `input` stays the actual `<input>` element with no wrapper `<div>` needed — the id/name/required-attribute wiring and the generic `fieldWrapper.appendChild(input)` after the switch statement didn't need to change.

This is purely a same-field example of the general "the field diagnostic confirmed the fix from a prior session is unrelated to the new complaint" pattern — before assuming a "field acts wrong" report means the earlier fix regressed, re-run the diagnostic and check whether the schema actually still matches the confirmed shape. It did here; the fix needed was cosmetic, not a re-litigation of the datetime-local detection logic.

### Follow-up: dark-mode picker popup + barely-visible calendar icon

Two more rounds of live feedback on this exact field, both traced to the same root cause and both now fixed:

1. **The native calendar+time picker popup rendered in light mode on an otherwise all-dark page.** `internal-form-portal-template.html` is a dark-only portal (hardcoded `background: #0a0d14 !important` on `body`, no light/dark toggle) — unlike the toggle-based templates (`dashboard-spa-main-template.html`, `it-asset-manager-template.html`, etc.), it never gained an `<meta name="color-scheme">` tag, because that tag was only ever added to templates that use the `html.dark` class-toggle system. Without it, the browser has no signal that this page wants dark native widget chrome, so the datetime-local picker's OS-level popup (calendar grid + hour/minute/AM-PM columns) defaulted to light regardless of how dark the surrounding page was. Fixed by adding `<meta name="color-scheme" content="dark">` to the template's `<head>`, plus a belt-and-suspenders `html, body { color-scheme: dark; }` rule in its own inline `<style>` block (this page has no `html.dark` class for the shared CSS's existing `html.dark { color-scheme: dark }` rule to key off of).
2. **The calendar icon added for the "looks like an open text field" fix above was itself barely visible** once the page's own `#ifp-form-mount input, select, textarea { background: ${C.input} !important; ... }` override (already in `pages/internal-form-portal.js`, forces every input onto this page's very dark navy input surface) is taken into account — the icon's default stroke color (gray-400/gray-500) has weak contrast against that near-black background. Since `rewst-dom-builder.js` is a shared library rendering this same DATE case for many portals with different surface colors (some light, some dark, some toggle-based), the fix is two-layered rather than a single hardcoded color: the shared library's default icon stroke was bumped from gray-500 to gray-400 (`src/rewst-dom-builder.js`, DATE case) as a modest universal improvement, and `pages/internal-form-portal.js`'s existing forced-input-style block gained its own `#ifp-form-mount input[type="date"], #ifp-form-mount input[type="datetime-local"]` override redrawing the same icon with `C.t2` (`#8096b4`, the muted blue-gray this page already uses for other secondary text/icons) so it reads clearly against `C.input`. Same pattern as this page's existing background/border/color/placeholder overrides — a page that forces its own dark input surface is responsible for re-declaring anything the shared library draws in a color tuned for a lighter default.
3. A third, related change made at the same time: the browser's own native calendar-picker-indicator icon (drawn automatically for `<input type="date">`/`<input type="datetime-local">`) would otherwise sit on top of and visually clash with the custom icon added by the fix above. `src/rewst-override-tailwind.css` now hides it globally (`input[type="date"]::-webkit-calendar-picker-indicator, input[type="datetime-local"]::-webkit-calendar-picker-indicator { opacity: 0; }`, not gated behind `html.dark` — it affects every portal, since every portal's DATE fields now draw their own icon) via `opacity` rather than `display: none`, so the indicator's click target still exists as a fallback even though only the custom icon is visible.

**If a future dark-only (non-toggle) portal template is built**, check it has `<meta name="color-scheme" content="dark">` (or the toggle-based `"dark light"` pattern plus an `html.dark` class, if it's meant to support both) from the start — this class of bug (light native widget chrome on an all-dark page) will recur otherwise, and it's easy to miss because most of the page looks correct; only OS-drawn chrome (date/time pickers, and to a lesser extent scrollbars) gives it away.

### MULTILINE_INPUT — the real field.type for paragraph/long-text fields

Reported live: the User Removal Form's "Internal/External Out of Office Message" fields rendered as single-line inputs in the portal, but as larger, formattable paragraph boxes on Rewst's direct form link. There was already a `case 'TEXTAREA':` in `createForm()`'s field-type switch, but it was speculative/unconfirmed — possibly dead code.

A live schema dump (same diagnostic-log-first pattern used for `schema.hidden` and DATE/datetime-local) confirmed the real field.type immediately: **`MULTILINE_INPUT`**, not `TEXTAREA`. Both Out of Office fields came back as `{ type: 'MULTILINE_INPUT', schema: { type: 'string', ... } }` — `schema.type` itself is just `'string'` and unhelpful, same shape of gap as DATE (where `schema.type` stayed `'date'` regardless of time support; the real signal lived elsewhere).

Fixed by adding `case 'MULTILINE_INPUT':` alongside the existing `case 'TEXTAREA':` (both fall through to the same textarea-rendering code) in `createForm()`. `TEXTAREA` is kept in case some other Rewst context ever reports that name, but `MULTILINE_INPUT` is the one that's actually been seen in the wild.

A secondary, generic `wantsTextarea(schema)` defensive check was also added to the `TEXT_INPUT` and `default` cases (checking things like `schema.multiline`, `schema.rows`, `schema.format === 'textarea'`, etc.) as a safety net for any *other* long-text field that doesn't come through as `MULTILINE_INPUT` — none of those keys have been confirmed real, but they're harmless no-ops if wrong, same philosophy as the DATE investigation's original guess-list.

### Enter key was implicitly submitting forms mid-fill

Reported live: pressing Enter while filling in any field (including trying to type a new line into a paragraph box) immediately submitted the form, even half-filled. This is standard HTML behavior — a keydown-Enter on a text-type `<input>` inside a `<form>` implicitly triggers the form's `submit` event as its default action, unless something cancels it — but it's unwanted here since Submit is meant to be a deliberate button click.

Fixed with a `form.addEventListener('keydown', ...)` in `createForm()` that calls `e.preventDefault()` for Enter on anything that isn't a `<textarea>` (where Enter should insert a newline — its native behavior already never submits the enclosing form) or a `<button>` (so the Submit button itself still works). Only `preventDefault` is called, never `stopPropagation`, so this doesn't interfere with other widgets' own Enter handling (the custom DROPDOWN/SELECT menu-toggle and the autocomplete's keyboard navigation both already call `preventDefault` on Enter themselves — calling it twice is harmless).

### Option-generator workflows firing (and erroring) before their field is even visible

Reported live across three forms (Global Group Management, New User Request, User Removal): "Group Members" fired its option-generator and showed "Failed to load options for Group Members" before the user had selected Create/Amend or an existing group — visible in the portal as a wall of red "Failed to load options for X" toasts the instant a form opened, none of which appear on Rewst's direct form link.

Root cause, found by reading `createForm()`'s structure rather than guessing: the field-creation loop calls each enumSourceWorkflow field's `loadOptions()` **unconditionally**, at the exact point that field is built (`// Load options on form creation` in both the DROPDOWN/SELECT and MULTISELECT cases) — and `updateFieldVisibility()`, which is what actually hides a field that shouldn't be shown yet, only runs **once, after the entire loop finishes** (`// Initial visibility evaluation after all fields are created`). So every conditional field's option generator had already fired — successfully or with an error — before the code that was about to hide it even ran.

Fix, in `createForm()`:
- A field's initial `loadOptions()` call is now gated on `rewstApp.evaluateFieldConditions(field, formValues).visible` — if the field isn't visible yet, the call is skipped entirely rather than fired and then hidden.
- A new `fieldOptionsLoaded` Set tracks which fields have been loaded at least once. `updateFieldVisibility()` now fires a field's loader the moment it transitions to visible, if it hasn't loaded yet — this is the "reveal-triggered" load that replaces the old "always load immediately" behavior for anything that starts hidden.
- `triggerOptionCascade()` (fired when a parent field's value changes) now checks whether the dependent field is currently hidden before calling its loader — if hidden, it skips the call and instead **deletes** the field from `fieldOptionsLoaded`, so the next time the field is actually revealed it fetches fresh values instead of either firing behind the scenes or serving a stale/never-run load.

Net effect: an enumSourceWorkflow field that's hidden by a condition never calls its workflow until the moment a user actually reveals it — matching the direct form link's behavior — and always does so with whatever values are current at that moment.

### Cross-org option-generator executions running under the wrong org ("Acme" instead of the selected customer) — fix attempted, then reverted after breaking everything else

Reported live: Global Group Management's "Group Members" and "Teams Owner" option-generator workflows, once the eager-firing bug above was fixed, still executed under the parent MSP org's ("Acme") Microsoft 365 context instead of the customer org ("Test & Dev") explicitly selected via Internal Form Portal's org picker — visible as the workflow returning wrong/no data or erroring against a tenant it wasn't supposed to touch.

**First fix attempt (reverted):** the theory was that `runWorkflowSmart()`'s "simple" `testWorkflow` execution — tried first, before ever falling back to trigger-based execution — doesn't reliably respect cross-org context even though `_executeSimple()`'s mutation is passed the correct `orgId: this.orgId`. So the fix made `runWorkflowSmart()` skip the simple attempt entirely whenever `options.triggerLookupOrgId` is set (the existing signal that a caller, i.e. Internal Form Portal, has mutated `this.orgId` away from the workflow-owning org), going straight to trigger-based resolution instead.

**Confirmed live, immediately after shipping: this broke virtually every other option-gen dropdown on New User Request** — errors like `No active trigger instance found for organization ... Available triggers: Pass Trigger` / `Options Gen` / `Options Trigger` / `M365 Trigger`, none of which are Group Members or Teams Owner. Root cause of the regression: `triggerLookupOrgId` is set on **every** enumSourceWorkflow call from this app (`createForm()` passes it unconditionally), but most of those *other* workflows are built on generic/pass-through triggers with **no real per-org `orgInstance`** for the selected customer at all — they only ever worked because the simple `testWorkflow` path doesn't need one. Forcing every option-gen through trigger-based resolution assumed every workflow has a matching org instance, which is false for the vast majority of them. The theory ("simple path is unsafe cross-org") was based on exactly one confirmed workflow and didn't generalize to the other ~15 option-gen workflows on that form.

**Reverted.** `runWorkflowSmart()` (`zip-graphql-js-lib-v3.js` and `zip-graphql-js-lib-v2-optimized.js`) is back to always trying the simple path first, falling back to trigger-based only on failure — identical to its pre-session behavior. The Group Members/Teams Owner wrong-org-context bug is **still open** and needs a fix scoped to those specific workflows (or a way to detect per-workflow whether trigger-based execution is available/needed), not a blanket app-wide change to `runWorkflowSmart`'s execution order. Lesson: a fix based on one confirmed failure, applied to a shared code path used by many callers with different needs, needs to be verified against *all* those callers before shipping — "confirmed on one workflow" is not "safe for every workflow that shares this call site."

### Fields with multiple stacked conditions didn't match the direct form link — sequential overwrite instead of combining

Reported live across all three forms: sections meant to show only when **multiple** conditions were all met (e.g. New User Request's mailbox-permissions/groups sections, several User Removal sections) stayed visible when they shouldn't, or vice versa — while single-condition fields worked correctly (all the earlier `schema.hidden`/object-`requiredValue`/static-TEXT fixes this session were about single-condition fields and were confirmed working).

Root cause, found by reading `evaluateFieldConditions()`'s loop rather than guessing: it processed `field.conditions` as a **sequential state machine** — each condition's action (`show`/`hide`/`required`) directly overwrote a single running `visible`/`required` value, so whichever condition happened to be **last** in the array won outright, regardless of what an earlier condition in the same array had already determined. A field meant to show only when BOTH "Create or Amend = Amend" AND "a group is selected" would flicker visible the moment either one was independently satisfied, because evaluating the second condition just clobbered whatever the first one had computed — there was no AND/combine logic at all, for any field with more than one condition.

Fix, in `evaluateFieldConditions()` (both graphql libs, identical): conditions are now partitioned by action before combining, instead of overwriting a single value as they're processed one at a time:
- `show` conditions are conjunctive (AND) — a field with N Show conditions is only visible once every one of them is met. A field with zero Show conditions is unaffected (stays at the default `visible = true`).
- `hide` conditions win outright the instant any one of them is met, overriding whatever the Show logic computed — this preserves the old single-condition behavior for the common one-hide-condition case, since with no Show conditions `visible` is already sitting at its default `true`.
- `required` becomes `true` if any `required` condition is met.
- `set` keeps applying the last **met** one's `actionValue` (unchanged — no stacking behavior was ever observed for `set`, so no new combination semantics were designed for it).

This was a structural fix derived directly from reading the algorithm — it doesn't depend on any newly-confirmed schema shape, unlike most of the other fixes in this file, so it applies regardless of which forms hit it. If a future report says "conditions still don't match the direct link" after this fix, the next diagnostic step is a live dump of that specific field's `conditions` array (action/sourceField/requiredValue/met for each) rather than re-guessing the combination logic again.

### A completed option-generator result can sit unselected until the user manually opens the dropdown

Reported live on New User Request's "Does User Exist" check: the option-generator workflow completed successfully and returned its one determination (e.g. "User does not exist, proceed"), but the closed DROPDOWN/SELECT box kept showing "Select..." — the result was sitting in the menu, unselected, until the user opened it and clicked it themselves. This field's whole purpose is to report a single yes/no-style outcome, not offer a real choice, so requiring a manual confirm click reads as broken.

Fixed in the DROPDOWN/SELECT case's `loadOptions()` (`createForm()` in `src/rewst-dom-builder.js`): right after `availableOptions` is built, if nothing is selected yet AND exactly one option came back, auto-select it (updates `selectedValue`/`formValues`, then runs `updateFieldVisibility()`/`triggerOptionCascade()` same as a real user selection would). Deliberately narrow — a dropdown that legitimately offers 2+ real choices is never auto-selected, only the single-result case. MULTISELECT wasn't touched since the report was specifically about a single-select box; apply the same fix there if the same complaint shows up on a MULTISELECT field.

### Raw Jinja `{% if %}...{% else %}...{% endif %}` control blocks inside a field's own body text — fixed (narrow, confirmed-shape resolver)

Reported live: a Warning-style static TEXT field on New User Request rendered its literal, unresolved template — `{% if "User" in CTX.user_exists.label|d %}This username is already in use...{% else %}Failed to check if user exists...{% endif %}` — as visible text instead of picking the right branch. This is a different shape of gap than the Field-Condition Jinja boolean expressions resolved earlier in this file: those control a field's Show/Hide/Required *evaluation*; this is Jinja `{% %}` control-flow syntax embedded directly in `schema.text` *body content*, deciding which of two literal message strings to display.

This is now resolved for the confirmed shape, via three pieces:

1. **Label tracking** (`dynamicFieldLabels` in `createForm()`, `src/rewst-dom-builder.js`) — a map parallel to `formValues`, keyed by `schema.name`, holding a DROPDOWN/SELECT field's currently-selected option's LABEL text. `formValues` can't be reused for this: `toOptionValue()` deliberately coerces every option value to a plain string for submission-payload/native-`<select>` parity, which discards the label entirely. Populated at every point a DROPDOWN/SELECT's selection can change: the option-click handler, the auto-select-single-option branch (see "A completed option-generator result can sit unselected..." above), and a fallback lookup for the static `schema.enum`/`schema.default` path (covers a field that's never touched by the user).
2. **Extended expression grammar** — `_evaluateJinjaCtxBooleanExpression` (both graphql libs) now delegates its term/and/or evaluation to a new sibling, `_evalJinjaExprCore(expr, formValues, formLabels)`, which both it and the body-text resolver share. The grammar gained two things beyond what's documented in "A condition with no resolvable source field can be a raw Jinja boolean expression" above: a dotted `CTX.<name>.label` reference (resolved against `formLabels`, not `formValues` — any other dotted property is still unsupported and aborts to `null`), and a `'<literal>' in CTX.<name>[.label]` substring/membership check (Jinja's `in` for strings is substring containment — CONFIRMED LIVE both on the "Does User Exist" if/else block and on Global Group Management's "Group Members" Show condition, which uses the identical `"Failure:" in CTX.user_exists.label|d or ...` shape). `_evaluateJinjaCtxBooleanExpression` also now strips Jinja whitespace-control dashes (`{{- ... -}}`) before parsing — confirmed live on New User Request's "Groups and Teams" condition, which uses that delimiter variant; the list-literal `in [...]` shape on that same condition (e.g. `CTX.primary_identity_provider|d|lower in ["azure_ad_sync", ...]`) remains unsupported and correctly aborts to `null`, same as an `ORG.VARIABLES.*` reference — still out of scope, same as ever.
3. **The if/else resolver itself** — `resolveJinjaIfElse(text)`, a closure inside `createForm()` (has access to `formValues`/`dynamicFieldLabels`/`rewstApp` without needing them passed in). Detects `{% if EXPR %}...{% else %}...{% endif %}` (and the else-less `{% if EXPR %}...{% endif %}` variant) via a regex built through string concatenation (never a literal `{%`/`%}` in source, per the Jinja2/HTML-component gotcha at the top of this file — including in *comments*, see the near-miss below), evaluates `EXPR` via `rewstApp._evalJinjaExprCore` (bare, no `{{ }}` wrapping — unlike a Field Condition's `requiredValue`), and substitutes the matching branch's literal text. An unresolvable `EXPR` (result `=== null`) leaves the original raw text untouched rather than guessing a branch — same "skip, don't guess" convention as everywhere else Jinja is partially resolved in this codebase.

Wired into two places in `createForm()`: the static TEXT field's initial render (`schema.text` is now passed through `resolveJinjaIfElse()` before `_markdownToHtml()`), and — critically — `updateFieldVisibility()`, which now re-runs `resolveJinjaIfElse()` against the field's raw template (cached per-field in a `fieldRawText` Map, since the resolved HTML overwrites the DOM each pass) every time it fires. This second wiring point matters because the confirmed example's `EXPR` depends on an option-generator's result, which doesn't exist yet at the moment the field is first created — the if/else block only resolves correctly once `updateFieldVisibility()` runs again after that option-gen loads and (per the auto-select fix) auto-selects its one answer.

**Near-miss while building this fix, worth flagging again explicitly**: the first draft of steps 2–3 above spelled out the actual Jinja delimiters (`{{`, `{%`, `%}`) literally inside source-code *comments* explaining what the regexes do — exactly the mistake already documented once in this file (see the Internal Form Portal section's own near-miss). `node build.js` reported 15/15 succeeded (that check only validates marker-replacement mechanics, not comment content), but the follow-up brace-sweep (`grep -c '{{'|'{%'|'%}'` across every `dist/*.html`) found the same handful of comment-only occurrences duplicated into all 15 compiled outputs, since the affected files (`rewst-dom-builder.js`, both graphql libs) are shared by every portal. Caught and fixed before shipping — every comment now describes the shapes in prose ("an if/EXPR/else/endif Jinja control block", "a dropdown-driven Show condition") instead of spelling out the delimiters, while the actual runtime code continues to build the delimiter strings via concatenation as it already did. This is now the second time this exact mistake has happened in this codebase — **before touching this file again, grep the diff itself for literal `{{`/`{%`/`%}` before running the brace-sweep on `dist/`, not after.**

Still out of scope, unchanged from before this fix: general Jinja templating (arbitrary control blocks, parenthesized boolean expressions, list literals, filters that actually transform a value rather than just being stripped as a no-op like `|d`/`|default(...)`). `_evalJinjaExprCore` remains a targeted resolver for confirmed shapes, not a Jinja interpreter — extend it only against a fresh live-confirmed example, per the standing convention in this file. (One specific `{% set %}` shape — a computed date threshold — IS now resolved; see the next section.)

### A `{% set %}`-computed date threshold used in a Show condition — fixed (narrow, confirmed-shape resolver)

Reported live on New User Request's "delay more than 29 days" warning callout: it showed unconditionally, before any start date was picked, and stayed visible after picking one. A live condition dump (captured earlier this session — see the diagnostic still in `createForm()`'s field-creation loop) showed the field's Show condition's `requiredValue` was:

```
{% set threshold = now() | convert_from_epoch | time_delta(days=29) | format_datetime("%Y-%m-%d") %}{{ CTX.start_delay == true and CTX.start_date > threshold }}
```

Two reasons this fell through to `null` (→ condition skipped → field defaults to visible) before this fix: (1) `_evaluateJinjaCtxBooleanExpression` required the whole `requiredValue` to start with the plain double-curly interpolation delimiter — a leading `{% set %}` statement doesn't; and (2) even past that, the evaluator only supported `==`/`!=` against a quoted string, not `>` against a bound Jinja variable.

Fixed with a new method, `_resolveJinjaSetDateThresholdPrefix(trimmed)` (both graphql libs), checked before the plain double-curly check in `_evaluateJinjaCtxBooleanExpression`. It matches exactly the confirmed filter chain (`now()` → `convert_from_epoch` → `time_delta(days=N)` → `format_datetime("%Y-%m-%d")`), computes the threshold date directly in JS using **UTC** date arithmetic, and textually substitutes the bound variable name (`threshold`) in the trailing expression with a quoted literal of that computed date before handing the result to `_evalJinjaExprCore`. UTC (not the browser's local timezone) was a deliberate choice: Rewst's workflow platform evaluates `now()` server-side, almost certainly in UTC, and the customer's own report — "the date i selected is a day out" — is exactly the symptom of a US-timezone browser's local "today" being one calendar day behind UTC's "today" for part of each day. Using UTC on our side matches the server's frame of reference instead of the viewer's.

This also needed `evalTerm` (the term-level comparison logic inside `_evalJinjaExprCore`) extended in two ways, since neither existed before: `>`/`<`/`>=`/`<=` operators (string comparison — correct for ISO `YYYY-MM-DD` dates, same lexicographic-sort-matches-chronological-order property the shared table library already relies on for date columns), and a bare `true`/`false` literal on the right-hand side of `==`/`!=` (the confirmed expression compares `CTX.start_delay == true`, not against a quoted string). An empty/unset value being compared with `>`/`<`/`>=`/`<=` resolves to `false` rather than aborting to `null` — deliberately, so a field gated on "is this date field past some threshold" never shows before the user has actually entered a date to compare, which is the other half of what was reported ("it was showing before I selected a date").

Still out of scope: any other `{% set %}` filter chain, any date format other than `%Y-%m-%d`, and CTX-to-CTX comparisons (e.g. comparing two form fields against each other rather than a field against a literal/computed constant) — all correctly abort to `null` and fall through to the pre-existing "skip this condition" behavior.

### A condition with no resolvable source field can be a raw Jinja boolean expression, not a broken reference

Follow-up to the multi-condition fix above: after shipping it, "Group Members" on Global Group Management still appeared before Create/Amend was selected. A temporary diagnostic added directly inside `createForm()`'s field-creation loop (since `debugForm()` couldn't be used here — see the next section) dumped the field's actual `conditions` array and showed the real shape: a single `hide` condition whose `requiredValue` was a raw Jinja boolean expression referencing two other fields directly — shaped like `CTX.create_or_amend_check != 'create' and not CTX.select_dist_group | d` wrapped in double-curly delimiters — with `sourceField` and `sourceFieldId` both empty. Rewst's Form Builder apparently lets a condition be authored as a full expression instead of the simple field-equals-value picker, and `evaluateFieldConditions()`'s `if (!sourceFieldName) continue;` silently discarded any condition shaped that way, which is exactly what "field is permanently visible regardless of other fields" looks like from the outside.

Fixed with a new, narrowly-scoped method, `_evaluateJinjaCtxBooleanExpression(rawValue, formValues)` (both graphql libs, identical): resolves `CTX.<name>` terms — each optionally prefixed with `not` and/or suffixed with Jinja's default filter (`| d` / `| default(...)`) — either bare (truthiness check against the live form value) or compared with `==`/`!=` against a quoted string literal, combined across terms with `and`/`or` (no parentheses; `and` binds tighter than `or`, matching Jinja/Python precedence). Returns `null` for anything outside that shape, and the caller treats `null` exactly like the old "no source field, skip" behavior — this is a targeted resolver for one confirmed pattern, not a general Jinja/CTX interpreter, and should not be extended to cover parentheses or other operators without a fresh live-confirmed shape to build against. Because the expression reads directly from the same `formValues` every other condition check already uses, it needs no extra wiring to re-evaluate on change — `updateFieldVisibility()` already re-runs `evaluateFieldConditions()` for every field on every relevant change.

### `debugForm()`'s single-form GraphQL query can return "not found" independent of org context — use a live diagnostic inside `createForm()` instead

While chasing the bug above, the natural first move was `await rewst.debugForm(formId)` in the console (an existing helper that dumps every field's schema and conditions — exactly the data needed). It failed with `Form ... not found` both while the portal had a customer org selected AND before any customer was selected (both org contexts tried, per the "verify against live data" convention). Since the *exact same form* was already rendering correctly with real data through `createForm()` in the same session, the org-context theory was ruled out — the two code paths use different underlying queries. `debugForm()` calls `_getForm()`, which runs a single-form-by-id query (`form(where: {id}, orgContextId)`) — the same query shape already flagged elsewhere in this file as unreliable for forms it doesn't have direct access to (see "Customer Portal — catalog and form rendering" above: `form(where: {id: X}, orgContextId: customerOrgId)` returns null for MSP-level forms from a customer session). `createForm()`'s working path never calls this query at all — the portal reuses form objects already fetched via the bulk `forms(where: {orgId})`-style listing query from boot.

Lesson: `debugForm()` is not a reliable diagnostic tool inside a portal that mutates `rewstApp.orgId` away from the logged-in org, regardless of which value you set `orgId` to. When you need to see a specific field's live schema/conditions in one of these apps, add a temporary `console.log` directly inside `createForm()`'s field-creation loop instead (gated on `field.conditions?.length > 0 || schema.hidden`, or a name/label regex match for the specific field being chased) — this runs in the exact code path that's already proven to have working access to the form, so there's no query-shape uncertainty to rule out first. Remove the diagnostic once the real fix is confirmed, same as every other investigation in this file.

### List-membership (`CTX.<name> in [...]`), parenthesized sub-expressions, and a `|length` filter — three more confirmed Jinja shapes, all fixed together

Reported live in one batch across both User Removal Form and New User Request: User Removal's action-dependent sections (Mailbox Actions: Mailbox Access/Prevent New Emails/Forward Mail/Set Out of Office Message; SharePoint/OneDrive Actions: OneDrive Access) showed unconditionally instead of only for removal actions 2/3/4; New User Request's "Allow sending as any of these Mailboxes?"/"Send As Mailboxes" and "Allow Sending on Behalf..."/"Send on Behalf Mailboxes" showed before any mailbox was selected.

Diagnostic data for all of these had already been captured earlier in the same investigation (the field-creation-loop condition dump described two sections up), so no fresh diagnostic was needed — the shapes were just previously unsupported:

- User Removal's fields all shared `requiredValue: "{{ CTX.removal_action.value in [\"action_2\", \"action_3\", \"action_4\"] }}"` — list membership with the CTX value on the LEFT (the reverse of the already-supported `"'<literal>' in CTX.<name>"` substring shape) and a dotted `.value` property (previously only `.label` was a resolvable dotted property).
- New User Request's mailbox fields used `"{{ (CTX.copy_user_groups == true or CTX.mailbox_access_groups == true) and CTX.shared_mailboxes|length > 0 }}"` (and a 3-term variant additionally requiring `CTX.shared_mailboxes_allow_send_as == true`) — a parenthesized or-group ANDed with a `|length` filter comparison against a bare number. Parentheses were explicitly documented as out of scope until now; `|length` was never implemented at all (only `|d`/`|default` were stripped as no-ops).
- The same two additions incidentally also fix "Groups and Teams" (`CTX.primary_identity_provider|d|lower in ["azure_ad_sync", "m365_ad_no_sync", "exchange_hybrid", "m365_only"] and (CTX.copy_user_groups == true or CTX.mailbox_access_groups == true)`), previously flagged as still out of scope in this file — it's the same list-membership-plus-parens combination, just with a `|lower` filter applied to the actual value before comparing (needed since the list's entries are lowercase but the identity-provider value coming back may not be).

Fixed in `_evalJinjaExprCore` (both graphql libs, kept identical):

- `resolveCtxRef` now accepts `.value` as a second resolvable dotted property (reads `formValues`, i.e. identical to the bare no-prop form — just spelled out explicitly in some conditions).
- A new `flattenParens(exprStr)` helper runs before the or/and split: it finds the first `(` that opens a genuine logical group (at the very start of the expression, or immediately after `and`/`or`/`not` — deliberately NOT any `(`, so a filter-call paren like a default filter's argument list is left alone rather than misparsed), recursively evaluates its contents via `_evalJinjaExprCore` itself, and substitutes the literal text `true`/`false` for the whole parenthesized group. Repeats until no more top-level parens remain (capped at 10 iterations). `evalTerm`'s bare-term branch now also recognizes literal `true`/`false` tokens directly, since that's what a flattened sub-expression becomes.
- A new list-membership branch in `evalTerm`, checked before the existing `==`/`!=`/`>`/`<` comparison branch: `CTX.<name>[.prop][|filters] in ["v1", "v2", ...]` — resolves the CTX path (applying `|lower`/`|upper` if present), then checks whether the resulting string is one of the quoted list literals.
- The comparison branch's filter-chain parsing was generalized: any `|filter` chain is now captured (not just a trailing `|d`/`|default`), and a `length` filter transforms the actual value into `Array.isArray(v) ? v.length : (typeof v === 'string' ? v.length : 0)` before comparing. The right-hand side parser now also accepts a bare unquoted number (needed for `> 0`-style length comparisons) in addition to quoted strings and bare `true`/`false`; when both sides are numbers the comparison is done numerically (not as strings — a multi-digit length would sort wrong lexicographically, e.g. `"10" < "9"`).
- The bare (no-operator) truthiness branch gained the same filter-chain parsing, so a bare `CTX.<name>|length` term (no comparison operator at all) checks `length > 0` directly.

Verified with a 26-assertion Node test harness run against both graphql libs directly (not through the browser) covering every confirmed shape above plus every previously-working shape (bool equality, date-threshold `>`, label-substring `in`, bare truthiness, simple `!=`) to guard against regression, plus the still-correctly-unsupported shapes (`!= none`, an `ORG.VARIABLES.*` reference) — all 52 assertions passed. Not yet re-confirmed live by Chase in the actual portal.

Still out of scope, unchanged: nested/multi-level parentheses beyond what `flattenParens` handles (each group is still just first-`(`-found, not a real recursive-descent parser — deeply nested or sibling multi-paren expressions on the same line haven't been tested), CTX-to-CTX comparisons, and any filter other than `d`/`default`/`lower`/`upper`/`length`.

### Option-generator workflows must also wait for their `inputFromFields` values, not just their own visibility

Reported live: New User Request's "Does User Exist" check appears instantly and errors, instead of waiting for the generated username the way Rewst's direct form link does. The existing lazy-load gating (see "Option-generator workflows firing... before their field is even visible" above) only ever checked whether the FIELD ITSELF was visible per its own Field Conditions — it never checked whether the field's `enumSourceWorkflow.inputFromFields` dependencies actually had values yet. A field with no Show condition of its own (like "Does User Exist") is visible from the moment the form renders, so its option-generator fired immediately — `buildOptionWorkflowInput` already omits an empty parent value rather than sending it, so the workflow ran with a missing required input and errored, exactly matching the reported symptom.

Fixed with a new `hasUnmetInputDependencies(wfConfig)` helper in `createForm()` (`src/rewst-dom-builder.js`), reusing the same `inputFromFields`-walking logic `buildOptionWorkflowInput` already has: true if any parent field's current `formValues` entry is empty/null/undefined. Wired into all three places an option-generator can fire: `maybeLoadOptionsNow` (initial field-creation gate), `updateFieldVisibility()`'s reveal-time loader, and `triggerOptionCascade` (fired when a parent field's value changes — now also re-checks whether the dependent still has *other* unmet dependencies before firing, in case a two-input option-gen has one input ready and one still empty). In all three spots, an unmet-dependency field is treated the same as a not-yet-visible one: skipped now, and (for the cascade/reveal paths) left out of `fieldOptionsLoaded` so it re-checks and fires the moment its inputs actually become ready.

This is a reasoning-based fix, not diagnostic-confirmed against a live schema dump of the "Does User Exist" field's own `enumSourceWorkflow.inputFromFields` config (unlike most other fixes in this file) — the fix is intentionally a strict no-regression generalization (a field with no `inputFromFields` at all, the overwhelming majority, is completely unaffected) of the already-established "don't fire before ready" philosophy, so it was shipped without a diagnostic round-trip first. Confirm directly against the reported symptom before assuming this is fully solved; if it isn't, the next step is a live dump of this specific field's `schema.enumSourceWorkflow` config.

### Option-generator items can carry available/total unit counts that the direct form shows but this portal was dropping

Reported live: New User Request's "Microsoft 365 License" MULTISELECT didn't show the "(1/3 free)" available/total suffix Rewst's direct form link shows next to each SKU. A temporary diagnostic (logging the raw `enumSourceWorkflow` option items for any field whose name/label matched `/licen/i`) captured the real shape on the next test: `{name, sku_id, consumed_units, licensed_units}` — e.g. `{"name": "Microsoft 365 Business Premium", "consumed_units": 2, "licensed_units": 3}`, confirming `free = licensed_units - consumed_units` and the exact target format (`"Microsoft 365 Business Premium - (1/3 free)"`).

Fixed in the shared `fetchWorkflowOptions` helper in `createForm()` (`src/rewst-dom-builder.js`) — not a per-widget fix — so it applies to both DROPDOWN/SELECT and MULTISELECT automatically per the Shared Widget Behavior Contract above: when a raw option item has numeric `licensed_units` and `consumed_units`, the label gets ` - (free/total free)` appended. Any other option shape (no matching keys) is completely unaffected. The temporary diagnostic, plus two other by-then-fully-confirmed temporary diagnostics from earlier sessions (the general Field-Condition dumper and the DATE-field schema dumper — both had already served their purpose and had their fixes shipped), were removed in the same pass once this was confirmed.

### Checklist for the next form-portal app

Before re-deriving any of this: read this section, the "Do NOT try to fix Jinja..." section above, and the "Customer Portal — catalog and form rendering" section's caveat. Specifically: don't build an iframe fallback assuming it respects an explicitly-picked org; expect some forms to have literal Jinja in visible text; remember `schema.hidden: true` is a field's *default* state, not a permanent override — Conditions win when present, and only a field with zero conditions should be treated as genuinely, permanently hidden; expect a dropdown-driven condition's `requiredValue` to sometimes be a full `{label,value}` option object rather than a plain value — compare against `.value` when it is; reuse `_markdownToHtml` rather than `.textContent` for anything description-shaped; make sure static TEXT/Markdown fields get registered in `fieldWrappers` just like any input field, or their Conditions will never be evaluated; if this app mutates `rewstApp.orgId` to act on behalf of a different org, pass `triggerLookupOrgId` (the org that actually owns the workflows) into `createForm()` so option-generator dropdowns can find their triggers via the trigger-based fallback path — but do NOT make `runWorkflowSmart()` skip the simple execution path based on `triggerLookupOrgId` alone; that was tried and reverted because most option-gen workflows have no real per-org trigger instance and only work via the simple path (see "Cross-org option-generator executions... fix attempted, then reverted" above); don't assume Field Conditions only apply to input-collecting field types — static Text/Markdown fields can have them too; a field with more than one condition needs AND/override combination logic, not sequential overwriting — see "Fields with multiple stacked conditions" above; an enumSourceWorkflow field must not fire its workflow until it's actually visible, and must re-fire fresh (not reuse a stale load) the moment it's revealed after being hidden — see "Option-generator workflows firing... before their field is even visible" above; MULTISELECT needs the exact same string-coercion treatment as DROPDOWN/SELECT (`toOptionValue`) — don't assume fixing one widget type covers the other; and don't assume a GraphQL type supports a field just because a sibling type does (Form vs Workflow tags) — query defensively with a fallback and a `*Supported` flag rather than assuming success; a dropdown/select's chosen option LABEL (not just its coerced value) can be needed by a Jinja expression (`CTX.<name>.label`) or an if/else block in a *different* field's body text — track it in a separate map (`dynamicFieldLabels`) alongside `formValues`, don't try to smuggle it back into `formValues` itself; a static TEXT field's body content can contain a raw `{% if %}...{% else %}...{% endif %}` block deciding between two literal messages, a different concern from a Field Condition's Show/Hide evaluation even though it can reuse the same expression evaluator — resolve it against the field's *cached raw template*, re-run on every `updateFieldVisibility()` pass (not just once at creation), since its expression commonly depends on a value that doesn't exist yet when the field is first built; and when writing source code that explains a Jinja shape, describe it in prose, never spell out the literal `{{`/`{%`/`%}` delimiters even in a comment — this has now bitten this codebase twice, and a comment-only occurrence still gets compiled into `dist/*.html` verbatim.

## Internal Forms Portal — Generic/White-Label Template

`internal-forms-portal-generic-template.html` + `pages/internal-forms-portal-generic.js`, compiled to `dist/internal-forms-portal-generic-compiled.html`, registered as its own `BUILDS` entry. This is a de-branded copy of the client-specific `internal-form-portal-template.html`/`pages/internal-form-portal.js` above — same engine, same fixes, same gotchas (everything in the section above applies here unchanged) — with every reference to the original client's name removed, meant to be the starting point for the *next* client's internal form portal rather than copy-pasting the branded version and hunting for names to change.

**What's different from the original:** the page title/log tag/`registerPage` key say "Internal Forms Portal" instead of the client name, and the three Rewst-tag constants that drive stage-based grouping (`TAG_STAGE_PROD`/`TAG_STAGE_UAT`/`TAG_STAGE_DEV`) are built from a single `TAG_PREFIX` constant near the top of `pages/internal-forms-portal-generic.js` instead of being hardcoded per-client strings. Everything else — the org picker, the shared `createForm()` engine, `evaluateFieldConditions`, the Jinja evaluator, the option-generator plumbing — is identical, since none of it was ever client-specific to begin with.

**To stand this up for a new client:**

1. Set `TAG_PREFIX` in `pages/internal-forms-portal-generic.js` to that client's naming convention (or leave it as `'Internal Forms Portal'` if the client only ever needs one). This value must exactly match the tags you actually apply to forms in Rewst — it's a live data dependency, not just display text (see "TAG-BASED GROUPING / HIDING" in that file).
2. If the org picker should be scoped to only orgs carrying a specific tag (see "Org Picker Tag Filter" below), set `ORG_PICKER_REQUIRED_TAG` to that tag name once you have it. Leave it `''` to show every managed org (default, matches the original client's current behavior).
3. Apply the matching Prod/UAT/Dev and Customer-Facing tags to forms in Rewst.
4. Build and paste `dist/internal-forms-portal-generic-compiled.html` into the new client's App Builder page.

No other code changes should be needed — if a new client's forms expose a gotcha not already covered by the "Internal Form Portal" section above, fix it in `src/rewst-dom-builder.js`/the graphql libs (shared by both the branded and generic builds) and document it there, not in this section.

**Keeping the two copies in sync:** `pages/internal-form-portal.js` (client-specific, live) and `pages/internal-forms-portal-generic.js` (this one) will drift in exactly one place by design — the `TAG_PREFIX`/`TAG_STAGE_*`/`ORG_PICKER_REQUIRED_TAG` values — and should otherwise stay identical. If you fix a bug in the client-specific copy's page-level logic (not the shared libs), check whether the same fix applies here too, the same "MULTISELECT lagging DROPDOWN/SELECT" lesson from the section above generalizes to "the branded copy lagging the generic one" (or vice versa) if the two are edited independently.

### Org Picker Tag Filter

Both the branded and generic builds support an opt-in org-picker filter: `getManagedOrganizationsWithTags()` (added to `src/zip-graphql-js-lib-v3.js`, mirroring `getAllFormsWithTags`'s unconfirmed-schema-field pattern — it does not swallow its own errors, so the caller can fall back to plain `getManagedOrganizations()` and flip `orgTagsSupported` off if `Organization.tags` isn't queryable on a given Rewst instance) plus a page-level `ORG_PICKER_REQUIRED_TAG` constant and `filterOrgsByRequiredTag()` helper. Defaults to `''` (disabled, shows every managed org — today's behavior, unchanged) so this ships with zero risk until a real tag name is supplied; flipping it on is a one-line edit once the tag exists in Rewst.

## Autotask Billing Reconciliation (separate App Builder app) — reads workflow Output, not CSVs

`autotask-billing-reconciliation-template.html` + `pages/autotask-billing-reconciliation.js`, compiled to `dist/autotask-billing-reconciliation-compiled.html`, its own `BUILDS` entry. No sidebar — `registerPage`/`navigateTo` boot-overlay shell copied from `it-asset-manager-template.html` (generic `#filter-drawer` reused for both the Filters panel and the per-customer detail panel, same as HaloPSA Asset Manager).

**Not to be confused with** the pre-existing `billing-reconciliation-template.html` / `pages/billing-reconciliation.js` app — that one is for a *different* customer, comparing ConnectWise Manage contract quantities against NinjaRMM/Datto/Huntress/SentinelOne/Duo/Pax8/Auvik/Proofpoint actual counts. This app is for a customer whose reconciliation workflow is Autotask + Sherweb + M365 + IT Glue based. Same *kind* of dashboard, two unrelated workflows/customers — hence the different app name rather than extending the existing one.

### Source workflow had no queryable output — fixed by exposing existing CTX vars, not by adding tasks

The uploaded workflow bundle (`Billing Reconciliation - Work-In-Progress`, live workflow ID `00000000-0000-0000-0000-000000000011`) only ever wrote its results to two places: CSV file attachments on a single monthly Autotask ticket, and a summary email. Neither is queryable by an App Builder page. Its own workflow-level output array was empty.

Rather than adding new tasks (a per-org variable-write loop, or a brand-new read-only workflow) — both of which mean touching or duplicating a live production workflow — the fix is purely additive: the workflow already computes everything needed and holds it in CTX after its existing tasks run. Adding five entries to the workflow's own **Output** tab (config-only, no task/wiring changes, zero execution-path risk) exposes: `comparison_results`, `all_org_results`, `data_fetched_orgs`, `m365_csv_map`, `m365_scoped_orgs` — each Output field just references the CTX variable of the same name. The dashboard then reads all of it in one call via `rewst.getLastWorkflowExecution(workflowId)`, same mechanism the sibling ConnectWise-based billing-reconciliation app already uses successfully. This is the cheapest fix available whenever a workflow already computes the right data in CTX but never surfaced it — check for an empty Output list before reaching for org-variable persistence or a new workflow.

Two of these five fields (`comparison_results`, `all_org_results`) are JSON-serialized inside the workflow (built by a text-templating task, not a native Jinja object) and so arrive as JSON **strings**, not arrays — the other three (`data_fetched_orgs`, `m365_csv_map`, `m365_scoped_orgs`) are plain Jinja list/dict literals and arrive as native objects. The page's `safeParseArray()`/`safeParseObject()` helpers handle either shape defensively (parse if string, use directly if already the right type) rather than assuming which one Output actually delivers — Rewst's output serialization can also re-stringify nested values depending on platform version, so trusting the "should be" shape from reading the workflow definition isn't safe on its own.

### Confirmed bug in the source workflow's own run_summary — dashboard computes its own rollup instead

`build_run_summary` counts `org_result.outcome` against the values `in_sync` / `billing_gap` / `provisioning_gap` / `exception` — but `org_result.outcome` (set by the `Fetch Org Billing Data` subworkflow) only ever holds `data_fetched` or `exception`. The three comparison-verdict values only ever appear on `comparison_results` rows (per `license_type`, from `compare_sku_billing`), never on `org_result` itself. So the workflow's own run-summary email always reports 0 for in_sync/billing_gap/provisioning_gap — a real bug in the customer's workflow, not something this dashboard can or should paper over silently. The dashboard does **not** read `run_summary` for that reason (it isn't even in the five Output fields added); it computes its own per-org worst-case status client-side from `comparison_results` (`computeOrgStatus()` in the page module), which is correct. Worth flagging back to whoever owns that workflow — the email's counts are misleading independent of this dashboard.

### Known WIP limitation in the source workflow — hardcoded 2-org test scope

`list_rewst_orgs` in the source workflow is currently hardcoded to a 2-item org-id list rather than calling the real managed-org list — consistent with the workflow's own name ("...Work-In-Progress"). The dashboard will only ever show those 2 orgs until that task is swapped for the real org-listing call. Not a dashboard bug — flag to whoever owns the workflow.

### M365 CSVs are parsed client-side, not restructured server-side

Unlike `comparison_results` (structured JSON), the M365 user/license data only exists in `m365_csv_map` as CSV text per org (org name → CSV text) — the structured version (`customers_data`, keyed the same way) exists only inside the M365 subworkflow's own execution context and is never published back to the parent workflow's CTX (only `m365_csv_map` and `m365_scoped_orgs` are). Changing that would mean editing the parent workflow's per-org subworkflow-call task to publish an additional field — a real task edit, not just an Output addition — so the cheaper fix was accepted instead: the dashboard parses each org's CSV client-side with the same minimal RFC4180-ish `parseCsv()` used by the sibling ConnectWise billing-reconciliation app. `m365_csv_map` is keyed by org name, not org id (unlike everything else, which is keyed by org id) — the page matches by name against the orgs already known from `comparison_results`/`all_org_results`/`data_fetched_orgs`, and creates a name-only org entry as a fallback if a CSV's org name doesn't match anything already known (shouldn't happen, but not enforced by the workflow, so not assumed).

### Customer detail is a full page view, not a drawer — client-side view switching, no second `registerPage`

Originally the per-customer License Reconciliation + M365 Users tables were rendered into the generic `#filter-drawer` (same pattern as HaloPSA Asset Manager). That got cramped fast — two full tables squeezed into a 384px drawer meant horizontal scrolling and clipped columns. Replaced with an in-page view switch instead of a second `registerPage` entry (this app has no sidebar/nav to hang a second page off of, and `navigateTo()` in the boot script takes no params to pass which org was selected anyway): the shell HTML has two sibling containers, `#abr-list-view` and `#abr-detail-view`; `showListView()`/`showDetailView(org)` toggle their `display` and swap the sticky header's `h1`/`.header-subtitle` text between the app name and the selected customer's name (captured once at boot as `DEFAULT_HEADER_TITLE`/`DEFAULT_HEADER_SUBTITLE` so `showListView()` can restore them). `openOrgDetail(org)` (called from the table row button, the "Jump to a customer" autocomplete, and anywhere else that needs to drill in) is now just a thin wrapper around `showDetailView(org)`.

`loadData()` calls `showListView()` at the top of every (re)load, so a Refresh always lands back on the list rather than leaving a stale detail view open for a customer whose data may have just changed shape. `showListView()` also calls `pickerWidget.clear()` (a reference to the "Jump to a customer" `RewstDOM.createAutocomplete` instance, set in `renderPicker()`) — without this, the autocomplete kept displaying whichever customer was last selected even after navigating back to the list view, which reads as if the list were still scoped to that customer. Confirmed live and fixed.

**The License Type filter was originally a side-drawer (`#filter-drawer`, `window.openDrawer()`) triggered from a header button** — reported live as wrong placement ("filter should live within the grid, not on top of the page"). Moved to `renderLicenseTypeFilterControl(host)`, called from `renderTableBody()` right before `renderActiveFilterBar(host)` — it renders directly inside `#abr-host`, above the table, alongside the removable filter chips. The generic `#filter-drawer` is now used **only** by the License Cost Settings drawer (`openSettingsDrawer()`); the header's "Filters" button was removed entirely. General takeaway: a filter control belongs adjacent to the data grid it filters, not behind a trip to the header — the table's own inline Status/M365 Data column filters already followed this; License Type didn't until this fix.

**License Type is a multi-select (`RewstDOM.createMultiSelect`), not a single dropdown** — a customer's reconciliation rows span multiple SKUs, so "match any of these selected SKUs" (OR within the filter) is the actually useful shape, not "match exactly one SKU." State changed from a single `licenseTypeFilter` string (`'all'` = no filter) to a `licenseTypeFilters` array (`[]` = no filter). The active-filter chip bar renders one removable chip per selected SKU (not one combined chip), matching the multi-select widget's own tag-per-value convention — dropping one SKU from the filter doesn't require clearing all of them. The org-level filter predicate is `licenseTypeFilters.length > 0 && !o.licenseRows.some(r => licenseTypeFilters.includes(r.license_type))`.

**Every visible table column is filterable, not just Status and M365 Data.** `buildTable()`'s `filters` option now includes `org_name` (Company), `licenseCount` (License Reconciliation), `m365Count` (M365 Users), and `ghostCount` (License Waste) alongside the original `status`/`m365Status` — requested live ("we should be able to filter on any of the fields within the table"). The table library's dropdown filter type renders a checkbox per distinct *raw* cell value (see the `LABEL_TO_COLOR` note above on why `status`'s raw value has to already be the human-readable label), so this works uniformly for genuinely categorical columns and lower-cardinality numeric ones (small integer counts) alike — no per-column filter-type decision was needed, "add it to the `filters` object" was sufficient for every column here.

The detail view's own tables (License Reconciliation, M365 Users) are full `RewstDOM.createTable()` instances with their own inline dropdown filters (`outcomeLabel` on the license table, `contact_type` on the M365 table) — same "interact with the data at that level too" bar as the top-level customer table, not a stripped-down read-only view.

### Actionable hero cards + methodology tooltips

The metrics row (`renderMetrics(orgs)`) does double duty as both a summary and a filter control:

- **Status cards** (In Sync / Billing Gaps / Provisioning Gaps / Exceptions) are clickable — click toggles `statusQuickFilter` to that status (click again to clear). `renderTableBody()` ANDs `statusQuickFilter` with the drawer's `licenseTypeFilter` and the table's own native column filters; `renderActiveFilterBar(host)` shows a removable chip for whichever quick filter is active so it's never a silent, undiscoverable state.
- **Total Customers / Ghost License** cards are inert (no click behavior) — nothing meaningful to filter to.
- **Est. Monthly Impact** card is clickable but wired differently — it opens `openSettingsDrawer()` (the license-cost input form) rather than filtering, since its entire point is "you haven't told me what these licenses cost yet" when uncosted.

Every card also renders an `info_outline` icon in its corner. Clicking it (with `stopPropagation()` so it doesn't also trigger the card's filter/drawer action) opens a small tooltip explaining exactly how that number is computed — e.g. Billing Gaps' tooltip says it counts orgs where `comparison_results` shows Autotask-billed units below Sherweb-provisioned units for any license type. This was added specifically because the cards are computed metrics, not raw platform counts, and anyone unfamiliar with the underlying reconciliation logic needs a way to audit what a number means without reading source. Same pattern belongs on any future computed/derived metric card in this codebase — a card that summarizes logic, not just a straight count, should carry a tooltip explaining the logic.

**Native `title="..."` tooltips don't reliably work inside Rewst's srcdoc iframe.** The methodology tooltips above were first built with plain `element.title = '...'` — reported live as "tips don't work." Replaced with a real DOM popover: a singleton `#abr-info-tooltip` div (same "one shared popover, positioned per-anchor" pattern as roadmap.js's `_ensureCellEditPopover`), shown via `attachInfoTooltip(anchorEl, text)` on `mouseenter`/`focus` and toggled on `click` (so it also works for keyboard users and touch/tablet, neither of which reliably triggers a native hover tooltip either). A single document-level click listener (attached once at module load, not per-render) dismisses it on any outside click. If a future app's hover-info doesn't show up, suspect native `title` first — this is now a confirmed, not just theoretical, limitation of the srcdoc iframe environment.

**Grid columns must stay proportional to card count — and a single grid sized "close enough" still leaves a dangling row.** `#abr-metrics` started at 5 cards and grew to 7 as the dollar-estimate/ghost-license cards were added; the fix at each step was bumping the column count (eventually `xl:grid-cols-6`) to "fit everything in one row." That broke visually: `createMetricCard`'s header is a fixed `flex items-start justify-between` with the ~48px icon circle competing against the title/subtitle for space, and at 6 columns each card was only ~220px wide — titles like "Provisioning Gaps" and "Possible License Waste" wrapped to 2 lines, subtitles wrapped to 3, card heights went uneven. Dropping to a single `grid-cols-1 sm:grid-cols-2 lg:grid-cols-4` grid (matching the roadmap overview strip's convention) fixed the wrapping but not the deeper issue — 7 cards in a 4-column grid still leaves a 4+3 split with an empty 4th slot on the last row, which reads as visually broken (confirmed live: "still not crazy about the grid").

The actual fix was splitting into **two grids**, not one: `#abr-metrics-primary` (`grid-cols-1 sm:grid-cols-2 lg:grid-cols-4`) holds the 4 core reconciliation-status cards (Total Customers, In Sync, Billing Gaps, Provisioning Gaps); `#abr-metrics-secondary` (`grid-cols-1 sm:grid-cols-3`) holds the 3 cost/risk cards (Exceptions, Est. Monthly Impact, Possible License Waste). Each card object in `renderMetrics()`'s `cards` array carries a `group: 'primary' | 'secondary'` field that routes it to the matching host in the `forEach`. **Rule of thumb: when card count doesn't divide evenly into a clean column count, split into multiple grids whose column count exactly matches each group's card count** — a mismatched single grid always leaves either wrapped text (too many columns) or an orphaned cell (too few), no matter which column count you pick.

**The status-key legend went through three design iterations before landing.** V1 was a bare `flex flex-wrap` row of badge+description pairs directly on the page background — reported live as not looking good. V2 wrapped it in a `.card` panel (bordered, padded, background) with a "Status key" label — also rejected live ("still don't like this"), at which point rather than guess a third time, `AskUserQuestion` was used to offer concrete directions (much more minimal / remove entirely / compact strip no box / something else); the user picked "compact strip, no box." V3 (current): no card/border/background at all — just `border-top`/`border-bottom` hairlines, shortened descriptions (e.g. "under-billed" instead of "Purchased > invoiced — under-billed"), and `|` divider characters between each badge+label pair, all in one thin `text-xs` row. **Takeaway: after a second rejected visual-design attempt on the same element, stop guessing and ask which direction to take it** — a third blind guess risks a third miss, and the concrete-options format (not an open-ended "what don't you like about it") gets a decisive answer in one round-trip.

### License Cost Settings + dollar-value estimates

`LicenseCostSettings` (persisted as the `acme_billing_recon_license_costs` org variable, following the standard Org Variable Persistence Pattern above) maps a license-type string to a monthly per-unit dollar cost, e.g. `{ "M365 Business Premium": 22, "Sherweb Exchange Online": 4 }`. `load()`/`save(costs)`/`_seed()`/`_parseValue()` mirror `RoadmapData`'s shape exactly (cached variable record, create-or-update). `costFor(licenseType, units)` returns `null` (not `0`) when a license type has no configured cost — the distinction matters because `sumDiscrepancyUnits()` needs to tell "this type costs $0/mo" apart from "we don't know what this type costs yet," and rolls up a `hasUnknownCostRows` flag so the Est. Monthly Impact card can show "(partial — N license types uncosted)" instead of silently understating the dollar total as if every uncosted row were free.

`openSettingsDrawer()` renders one dollar-input field per distinct license type found in `comparison_results` (via `getUniqueLicenseTypes()`), pre-filled with any already-configured cost, Save persists via `LicenseCostSettings.save()`. Costs are **not** tied to individual customers — one shared cost table applies across every org in the workflow's scope, since license pricing (Sherweb/M365 SKU rates) is a vendor-side constant, not something that varies per customer.

Deliberately **not** cross-mapped: ghost-user licenses (from the M365 CSV) are never priced, even though the M365 CSV's flag columns look superficially similar to `comparison_results`' license-type names (e.g. CSV column "Business Premium" vs. reconciliation's "M365 Business Premium" or similar short-but-different naming). Attempting an automatic string match between the two naming schemes risked silently mis-costing ghost licenses against the wrong SKU. If ghost-license dollar estimates are wanted later, the safer path is a second, explicit cost table keyed by the CSV's own flag-column names rather than trying to reconcile the two naming schemes automatically.

### Ghost License Detection

A "ghost user" is an M365-licensed user with **no corresponding billable presence** in Autotask/IT Glue — i.e. someone the customer is paying Microsoft for but who isn't a recognized contact worth billing forward. Detection lives entirely in the M365 CSV parsing path, since that's the only data source with per-user contact-type context:

- `GHOST_CONTACT_TYPES = ['Not in IT Glue', 'Non Billable']` — the M365 CSV's own `contact_type` column values that mark a user as non-billable.
- `hasAnyLicense(user)` — true if any of the CSV's per-SKU flag columns are truthy for that row (defensive against the CSV only ever representing licenses as boolean flag columns, not a single "license" field).
- `isGhostUser(user)` — `GHOST_CONTACT_TYPES.includes(user.contact_type) && hasAnyLicense(user)`. A non-billable contact with **no** license isn't a ghost — there's nothing to reclaim spend on.
- `computeGhostUsers(m365Users)` filters the full per-org M365 user list down to ghosts; called once per org right after CSV parsing in `loadData()`, cached on `org.ghostUsers` (defaulted to `[]` in `ensureOrg()` so every org object has the field even before M365 data loads or if an org has none).

Surfaced in two places: the "Possible License Waste" hero card (count across all orgs, `block` icon — chosen over `person_off` after uncertainty about whether that ligature exists in the classic, non-Outlined Material Icons set this template loads) and a dedicated callout card + table in the per-customer detail view, shown only when `org.ghostUsers.length > 0`.

### Trend Over Time (Reconciliation History)

Reads the workflow's **execution history**, not just its latest run, to answer "is this getting better or worse over time" and "what changed since last run."

- `fetchExecutionHistory(limit = 12)` — a dedicated `rewst._graphql()` query on `workflowExecutions`, filtered to `WORKFLOW_ID` + `rewst.orgId`, selecting `id, status, createdAt, conductor { output }`. Written from scratch rather than reusing an existing wrapper: `rewst.getRecentExecutions()` doesn't select `conductor.output` at all (it's built for fleet-wide scanning across many workflows, not single-workflow output history), and `rewst.getExecutionStatus(id, true)` does include output but also always drags in `taskLogs`, unneeded overhead for 12 runs' worth of history.
- `summarizeRunOutput(output)` — parses one run's Output blob into a rollup: counts per outcome (`inSync`/`billingGap`/`provisioningGap`/`exceptions`), `underBilledUnits`/`overProvisionedUnits`, and a `gapKeys` Set (`${org_id}::${license_type}` for every non-in_sync row) used for run-over-run diffing.
- `loadTrend()` — fetches history (lazily, once — cached in `trendRuns`), summarizes each run, diffs the two most recent runs' `gapKeys` to find gaps that are **new this run** (present in the latest, absent from the prior), and annotates the live `allOrgs` data: `licenseRows[].isNew` (per-row) and `org.hasNewGap` (per-org, for the top-level table). Re-renders whichever view is currently open (top-level table always; detail view too, if `selectedOrgId` is set) so "NEW" badges appear without requiring a manual refresh.
- `renderTrendTable(runs)` — a `RewstDOM.createTable` of run history, sortable by the raw ISO `createdAt` value with a `fmtDateTime` display transform (the library's ISO-date short-circuit sort works here the same as the roadmap's `targetDate` column).
- UI: a "Show/Hide Reconciliation Trend" toggle button plus an info-icon tooltip (same methodology-disclosure convention as the hero cards) explaining that gap-detection compares only the two most recent runs, not the full history. Toggling hides/shows the trend table without discarding the cached fetch — reopening doesn't re-fetch.
- "NEW" badges appear in two places once trend data has loaded: the top-level table's `org_name` cell (org has at least one newly-appeared gap) and the detail view's License Reconciliation table's `outcomeLabel` cell (that specific license-type row is the newly-appeared gap). Both are visual-only annotations layered onto the existing row data — they don't affect filtering/sorting.
- `loadData()` resets `trendRuns = null` and clears the trend UI on every fresh load (Refresh button, initial boot) since a new load can shift which runs are "the two most recent" — a stale cached diff from before a refresh would misattribute which gaps are actually new.

### Gradient-reference redesign — expandable Account/Service table, Revenue/Profit framing, stubbed Approve action

Acme sent a screenshot of a third-party tool ("Gradient," a Contract Reconciliation screen) as the target layout: expandable Account rows nesting Vendor/Service rows, PSA/Vendor-count/Change columns, row checkboxes, a bulk "Approve" action, a Group By control, and prominent Profit/Revenue $ header numbers. Before building, three genuinely blocking questions were clarified live via `AskUserQuestion` rather than assumed (per this project's "never assume" instruction): (1) full layout adoption vs. visual-pattern-only vs. narrower scope — chose full adoption; (2) whether "Approve" needs a real Autotask write-back or just visual — **no sync workflow exists yet**, build the UI now with an honest stub; (3) whether the reference's Profit/Revenue $ framing should replace the existing Billing Gap/Provisioning Gap language — yes. A follow-up mid-turn message ("count in PSA, count in ITGlue OR Sherweb, change, checkbox to sync to Autotask as an approval") surfaced a second real gap — the comparison source varies by service (some against Sherweb, some against IT Glue) — which the workflow doesn't support today; confirmed live rather than assumed, and handed off as a spec doc (see below) rather than guessed at.

**Revenue Opportunity / Profit at Risk header tiles** (`renderDollarHeader()`, `#abr-dollar-header`) — two big $ stat tiles above the fold, modeled on the reference's PROFIT USD/REVENUE USD header numbers, but deliberately **not** colored as unconditional "good news" green arrows the way the reference tool's own framing is: an increase in either number here is *more* discrepancy, not more money made. "Revenue Opportunity" = `underBilledDollars` (Billing Gap $ — money currently paid to the vendor but not billed to the customer — recoverable). "Profit at Risk" = `overProvisionedDollars` (Provisioning Gap $ — money currently billed to the customer that isn't backed by an actual vendor-confirmed seat — real revenue today, exposure once corrected). Both carry a methodology tooltip for this exact reason — an unlabeled "$307K ↑" reads as unambiguously good in the reference tool; here it isn't. The former "Est. Monthly Impact" secondary metric card was **removed** (not left as a duplicate) once these tiles existed — its `underBilledDollars + overProvisionedDollars` combined figure is superseded by seeing the two components separately. Secondary metrics grid dropped from 3 columns to 2 (Exceptions, Possible License Waste) to match the reduced card count, per the existing "grid columns must stay proportional to card count" rule elsewhere in this section.

**Reconciliation table rebuilt as expandable Account/Service rows** (`pages/autotask-billing-reconciliation.js`, the block above `renderTableBody`) — replaces the old flat `RewstDOM.createTable()` customer list entirely. This **cannot** be built on `RewstDOM.createTable` — that component has no concept of a parent row expanding into child rows — so it's hand-rolled `<table>` HTML/DOM, same "the shared library doesn't fit, build it directly" precedent as the kanban/date-picker work in `pages/roadmap.js`.

- `buildServiceRows(orgs)` flattens every org's `licenseRows` into one row per (org, license_type) — the unit of selection/approval. `change = purchased_qty − invoiced_qty`: positive = vendor has more than what's billed (billing_gap direction); negative = billed more than the vendor shows (provisioning_gap direction). `source` is hardcoded `'Sherweb'` on every row today — see the IT Glue spec doc below for why, and why the field exists in the row shape already even though it's always the same value right now.
- `groupServiceRows(serviceRows, orgs)` groups by the `groupBy` state (`'account'` | `'license_type'`). Account grouping pre-seeds a group for **every** org, including ones with zero service rows (exception/no-data orgs), so they still appear — matching the old flat table's "every org gets a row" guarantee. License-type grouping has no natural empty bucket for a zero-row org, so those orgs are simply absent from that view; a footer note says how many and points back to Account grouping.
- `groupAggregate(g)` sums PSA/Vendor/Change/$ across a group's rows and picks a worst-case status (reuses the already-computed `org.status` when grouping by account; recomputes billing_gap > provisioning_gap > in_sync > no_data when grouping by license_type, since there's no single "license type status" precomputed anywhere).
- `sumGroupDollars(rows)` mirrors `sumDiscrepancyUnits`'s "don't silently treat unknown-cost as zero" convention — tracks `hasUnknown` separately from the summed total, surfaced as a trailing `+` on the group's $ cell (`groupDollarCellHtml`).
- Selection is a `Set` of `"org_id::license_type"` keys (`selectedServiceKeys`), not DOM state. `toggleGroupSelection(groupKey, shouldSelect)` **recomputes** the group's rows from source data (`buildServiceRows`/`groupServiceRows`) rather than querying the DOM for child checkboxes — deliberately, since a `license_type` string used as a DOM attribute-selector value could contain characters unsafe for a CSS selector (spaces, quotes); recomputing from source data sidesteps that entirely.
- All click/change/input handling is **delegated once** on `#abr-host` (`setupReconciliationTableDelegation()`, called once at boot) rather than re-bound on every `renderTableBody()` call — `#abr-host` itself is never destroyed, only its `innerHTML` is rebuilt, so re-binding per-render would stack duplicate listeners across every re-render. (The old flat table's `wireRowClicks(host)` had this exact stacking issue too, just never surfaced as a real bug at that data scale — worth checking any future per-render `addEventListener` call in this codebase for the same footgun.)
- The search box (`#abr-recon-search`) gets torn down and rebuilt on every keystroke, since `renderTableBody` clears and rebuilds `#abr-host`'s entire `innerHTML` on every call — including the call the search input's own `input` event triggers. Without intervention this loses focus after every character typed. Fixed by capturing `document.activeElement`'s id + `selectionStart` at the top of `renderTableBody()` and restoring focus + caret position at the end, only when the search box was the focused element.
- No per-column sort or pagination — a deliberate v1 scope cut given the dataset size this app operates at (~dozens of orgs). Default sort is worst-status-first, then $ impact desc, same convention as the old flat table. If a future customer's org count grows large enough that this becomes a real problem, add pagination to `renderReconciliationTable` rather than reaching back for `RewstDOM.createTable` (which still can't do the expand/collapse hierarchy).

**Approve action is a real, honest stub, not a fake success path.** `handleApproveSelected()` opens the generic drawer (`window.openDrawer()`, same drawer Settings uses) with a clear "Nothing has been changed in Autotask" notice and a list of exactly what *would* change (`Autotask {psaQty} → {vendorQty}`) for each selected row — never a success toast, since no workflow exists yet to actually perform the write. See `docs/autotask-sync-workflow-spec.md` for what that workflow needs to do and exactly what changes in this page once it exists (resolve its trigger explicitly, same pattern as `pages/it-troubleshooting.js`'s `askBrain()` — do not use `runWorkflowSmart()` once a second trigger exists on that workflow).

**Group By control** (`renderReconciliationToolbar`) — `RewstDOM.createStyledDropdown` toggling `groupBy` between `'account'` and `'license_type'`, clearing `expandedGroups` on switch (an expanded group key from one grouping dimension is meaningless in the other).

**The IT Glue-vs-Sherweb data-source gap is a real workflow build, not a config addition** — unlike the earlier `comparison_results` Output-field exposure (pure config, no task changes), reconciling non-Sherweb services against IT Glue needs new task logic to query IT Glue and needs Acme to define, per service, which IT Glue configuration type/tag/field counts as a unit. Written up as `docs/itglue-service-reconciliation-spec.md` rather than guessed at — the recommended integration shape (add a `source` field to existing `comparison_results` rows rather than a second Output array) keeps the App Builder page's parsing change to one line once that data exists, since `buildServiceRows()` was already written source-agnostic.

## Internal Form Portal — Live Status tracker's orgId gap (v3 lib never got the override that v2-optimized already has)

Chase asked whether Internal Form Portal's "Live Status" execution tracker (`trackExecution()`/`renderTrackerPanel()`/the header badge+drawer in `pages/internal-form-portal.js`, identical twin in `pages/internal-forms-portal-generic.js`) is "built out to where it will work." The UI/polling shell was already fully built — button, badge, drawer, 3s `setInterval` polling via `rewst.getExecutionStatus()` — but a real, confirmed gap meant it would silently misfire under a specific, plausible usage pattern for this app.

**The bug, in two parts, both required to actually manifest:**

1. **The polling call site already anticipated needing an org override** — `trackExecution()`'s `setInterval` callback called `rewst.getExecutionStatus(executionId, false, false, entry.orgId || selectedOrgId)`, a 4th argument — but `getExecutionStatus` in `src/zip-graphql-js-lib-v3.js` (the lib Internal Form Portal actually uses) only ever took 3 parameters and hardcoded `orgId: this.orgId` in its GraphQL call. The 4th argument was silently discarded. Confirmed via direct `Read` of the function body, not assumed. This same gap existed in `_executeWithTrigger` and `_waitForCompletion` in v3 — none of the three accepted an orgId override, and `runWorkflowWithTrigger` never destructured `options.orgId` at all (only `onProgress`).
2. **`trackExecution(executionId, formName, orgName)` never set `entry.orgId` in the first place** — it only ever accepted 3 params, so `entry.orgId` was always `undefined` and every poll fell back to `selectedOrgId`, the module-level "whichever org is currently selected in the picker" variable. This works fine as long as the tech stays on one customer until that submission's execution finishes. It breaks the moment a tech submits a form for Customer A, then clicks "Switch Customer" to move on to Customer B *before* Customer A's execution reaches a terminal status — `selectedOrgId` flips to B, and A's still-polling execution starts querying under B's org context, which correctly returns "not found" (a real `workflowExecution` lookup miss, not a transient propagation delay) and the tracker row silently stops updating (the poll's catch block only does a `console.warn`, no user-facing error). Internal Form Portal is explicitly a multi-customer admin tool where this move-to-the-next-customer pattern is normal, not an edge case.

This is the same architectural pattern already documented for HaloPSA Asset Manager ("Bigger bug found right after: every customer loaded Acme's own data") and Internal Form Portal's own option-generator trigger-lookup fix above — an `id` alone doesn't pin execution/lookup context on Rewst's platform; a separate `orgId` field does, and any code path that lets a single session act across more than one org needs to carry that `orgId` explicitly end to end rather than reading whatever the "current" org happens to be at the moment of the call. `zip-graphql-js-lib-v2-optimized.js` (used by HaloPSA Asset Manager) already had the fix; it was simply never ported to `zip-graphql-js-lib-v3.js` (used by every form-portal app) because nothing in this lib had previously needed to poll an execution across an org switch.

**Fix**, mirroring the already-proven v2-optimized pattern exactly:

- `getExecutionStatus(executionId, includeOutput, includeTriggerInfo, orgId = null)` — `const targetOrgId = orgId || this.orgId;` used in the GraphQL variables.
- `_executeWithTrigger(triggerInstanceId, triggerId, input, orgId = null)` — `targetOrgId` used for `orgId`/`organization.id`/`trigger.orgId` in the `testWorkflowTrigger` mutation.
- `_waitForCompletion(executionId, onProgress = null, orgId = null)` — threads `orgId` into both of its own `getExecutionStatus` calls.
- `runWorkflowWithTrigger(triggerInstanceId, triggerId, inputData, options)` — now destructures `const { onProgress, orgId } = options;` and passes `orgId` to both `_executeWithTrigger` and `_waitForCompletion`. Every pre-existing call site that doesn't pass `options.orgId` is unaffected (defaults to `this.orgId` throughout).
- `trackExecution(executionId, formName, orgName, orgId)` — now takes and stores a 4th param, captured **at submission time** (`org?.id`, from the org object already in scope at the `onSubmit` callback) rather than read from `selectedOrgId` at poll time. Every poll now calls `rewst.getExecutionStatus(executionId, false, false, entry.orgId)` — no more `|| selectedOrgId` fallback needed, since `entry.orgId` is now reliably set at creation. Applied identically to both `pages/internal-form-portal.js` and `pages/internal-forms-portal-generic.js`.

**Not fixed, deliberately, as out of scope**: while reading `runWorkflowWithTrigger` in both libs to make this fix, spotted a separate, pre-existing bug — `result.submittedInputs = this._extractSubmittedInputs(layer)` references an undefined `layer` variable in at least 5 places across `zip-graphql-js-lib-v3.js` (`runWorkflow`, `runWorkflowWithTrigger`, `submitForm` ×2, plus one more) and at least 1 in `zip-graphql-js-lib-v2-optimized.js`. This only executes (and would throw `ReferenceError`) when `result.type?.toLowerCase() === 'form submission'` — a narrow, likely rare path. A one-line guess-fix (swapping `layer` for `result`) was tried and reverted after checking `_extractSubmittedInputs`'s other call sites (lines ~5492/5526 in v3): it expects the **raw execution context object** (with `organization`/`trigger_instance`/`form_data` keys), which `result` (the `_waitForCompletion` return shape — `{execution, taskLogs, success}`) does not have. Fixing this properly needs tracing what the real raw-context variable should be in each of the ~6 call sites, not a blind rename — flag to Chase as a separate, distinct bug rather than silently patching it with an unverified guess.
