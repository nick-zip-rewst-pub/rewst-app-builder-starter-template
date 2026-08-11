# Rewst App Builder Apps

A collection of single-page apps built on the Rewst App Builder platform — Automation Roadmap, customer-facing portals, and a Huntress billing reconciliation tool. Each app compiles to a single self-contained HTML file that gets pasted into a Rewst App Builder HTML component.

> **Foundation:** This repo extends Nick Zipse's [Rewst App Builder starter template](https://github.com/) — `RewstApp` (GraphQL wrapper), `RewstDOM` (UI component library), and the Tailwind-based Rewst theme all came from there. The apps in `pages/`, plus the live-customer fixes documented in `CLAUDE.md`, are the additions.

## Apps in this repo

| App | Source | Compiled | Purpose |
|---|---|---|---|
| **Automation Roadmap** | `pages/roadmap.js` | `dist/dashboard-spa-main-compiled.html` | Customer-facing planning artifact: tracks automations with benefit tags, status, time-savings estimates, and a business-leader hero strip |
| **Client Portal** | `pages/portal.js` | `dist/client-portal-compiled.html` | Customer-facing portal — org picker, recent activity feed, and form submission via getAllForms() + trigger resolution |
| **Customer Portal** | `pages/customer-portal.js` | `dist/customer-portal-compiled.html` | Generic customer-facing form portal |
| **Customer Portal Admin** | `pages/customer-portal-admin.js` | `dist/customer-portal-admin-compiled.html` | Admin view paired with the customer portal |
| **MSP Portal** | `pages/msp-portal.js` | `dist/msp-portal-compiled.html` | MSP-facing portal for managing customer-side automations |
| **End-User Portal** | `pages/end-user-portal.js` | `dist/end-user-portal-compiled.html` | End-user-facing portal |
| **Huntress Billing Reconciliation** | `pages/huntress-recon.js` | `dist/huntress-recon-compiled.html` | Internal tool: detect Huntress seat-count vs. PSA billing discrepancies |
| **HaloPSA Asset Manager** | `pages/it-asset-manager.js` | `dist/it-asset-manager-compiled.html` | Internal tool: HaloPSA asset dashboard — search/filter/group, view/edit status, assignment, and notes |

## Quick start

1. Clone this repo
2. Run `node build.js` — this compiles every app in the `BUILDS` array of `build.js` into a single HTML file in `dist/`
3. Copy the contents of the relevant `dist/*.html` into the HTML container of a Rewst App Builder page

No `npm install` needed — the build is plain Node `fs` operations, no dependencies.

## Deploying the Automation Roadmap to a customer

For AS/CS workflow:

→ **See [`docs/automation-roadmap-how-to.md`](docs/automation-roadmap-how-to.md)** for the step-by-step deployment guide (region-aware: US / UK / EU Templates V2 URLs included).

## Architecture and patterns

→ **See [`CLAUDE.md`](CLAUDE.md)** for the living architecture reference. Covers the build system, the org-variable persistence pattern, the benefit-tag taxonomy, dark mode, the print stylesheet, the inline-cell editor infrastructure, library customizations (including the 500-variable bug + fix), and a per-module breakdown of what's been built.

## Project structure

```
├── build.js                           # BUILDS array → compiled HTML files
├── dashboard-spa-main-template.html   # HTML shell for the Automation Roadmap
├── portal-template.html               # HTML shell for the Client Portal
├── customer-portal-template.html      # ... + other per-app templates
│
├── pages/                             # One file per app (renders into its template)
│   ├── roadmap.js
│   ├── portal.js
│   ├── customer-portal.js
│   ├── msp-portal.js
│   ├── huntress-recon.js
│   └── ...
│
├── src/                               # Shared libraries across all apps
│   ├── rewst-dom-builder.js           # RewstDOM — UI components
│   ├── zip-graphql-js-lib-v2-optimized.js  # RewstApp — Rewst GraphQL wrapper
│   └── rewst-override-tailwind.css    # Rewst theme + dark mode + print styles
│
├── dist/                              # Compiled output — what gets pasted into Rewst
│
├── docs/
│   ├── automation-roadmap-how-to.md   # AS/CS deployment guide
│   ├── roborewsty-huntress-billing-recon-prompt.md
│   └── ...
│
├── CLAUDE.md                          # Architecture, patterns, gotchas — the living reference
└── README.md                          # You are here
```

## Adding a new app

1. Create a new `<name>-template.html` (the HTML shell with `{{ MARKER }}` placeholders)
2. Create a new `pages/<name>.js` (the render logic for the app)
3. Add a new entry to the `BUILDS` array in `build.js`:
   ```js
   {
     name: 'My New App',
     template: 'my-app-template.html',
     output: 'dist/my-app-compiled.html',
     markers: {
       '{{ CSS_THEME }}':   'src/rewst-override-tailwind.css',
       '{{ GRAPHQL_LIB }}': 'src/zip-graphql-js-lib-v2-optimized.js',
       '{{ DOM_BUILDER }}': 'src/rewst-dom-builder.js',
       '{{ PAGE_MY_APP }}': 'pages/my-app.js',
     },
   },
   ```
4. Run `node build.js` — your app is now in `dist/`

## Gotchas (top of mind)

The biggest one is **Rewst's Jinja2 template engine runs HTML component content before render**. Anything that looks like `{%`, `%}`, `{{`, or `}}` in the compiled output will silently break the page (`SyntaxError` at `about:srcdoc:1:1`). Avoid these sequences in JS code by assembling them at runtime (`'{' + '%'`) or using character-class regexes. Full detail in CLAUDE.md.

The other big one: **the 500-variable bug**. Customers with >500 org variables saw `roadmap_data` past the lib's default fetch cutoff, causing the roadmap to silently re-seed and wipe their data on every refresh. Fixed via `getOrgVariablesWithOrgByName()` — see CLAUDE.md Library Customizations section.
