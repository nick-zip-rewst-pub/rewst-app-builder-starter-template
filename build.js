#!/usr/bin/env node
/**
 * Build Script
 * Combines source files into compiled, self-contained HTML files for each
 * App Builder app defined below. Each build entry is independent — adding a
 * new app means appending an entry to BUILDS without touching existing apps.
 *
 * Usage: node build.js
 */

const fs = require('fs');
const path = require('path');

const REPO_ROOT = __dirname;

const BUILDS = [
  {
    name: 'Dashboard (roadmap)',
    template: 'dashboard-spa-main-template.html',
    output:   'dist/dashboard-spa-main-compiled.html',
    markers: {
      '{{ CSS_THEME }}':   'src/rewst-override-tailwind.css',
      '{{ GRAPHQL_LIB }}': 'src/zip-graphql-js-lib-v2-optimized.js',
      '{{ DOM_BUILDER }}': 'src/rewst-dom-builder.js',
      '{{ PAGE_ROADMAP }}': 'pages/roadmap.js',
    },
  },
  {
    name: 'Client Portal',
    template: 'portal-template.html',
    output:   'dist/client-portal-compiled.html',
    markers: {
      '{{ CSS_THEME }}':   'src/rewst-override-tailwind.css',
      '{{ GRAPHQL_LIB }}': 'src/zip-graphql-js-lib-v3.js',
      '{{ DOM_BUILDER }}': 'src/rewst-dom-builder.js',
      '{{ PAGE_PORTAL }}': 'pages/portal.js',
    },
  },
  {
    name: 'MSP Client Portal',
    template: 'msp-portal-template.html',
    output:   'dist/msp-portal-compiled.html',
    markers: {
      '{{ CSS_THEME }}':   'src/rewst-override-tailwind.css',
      '{{ GRAPHQL_LIB }}': 'src/zip-graphql-js-lib-v3.js',
      '{{ DOM_BUILDER }}': 'src/rewst-dom-builder.js',
      '{{ PAGE_PORTAL }}': 'pages/msp-portal.js',
    },
  },
  {
    name: 'Internal Form Portal',
    template: 'internal-form-portal-template.html',
    output:   'dist/internal-form-portal-compiled.html',
    markers: {
      '{{ CSS_THEME }}':   'src/rewst-override-tailwind.css',
      '{{ GRAPHQL_LIB }}': 'src/zip-graphql-js-lib-v3.js',
      '{{ DOM_BUILDER }}': 'src/rewst-dom-builder.js',
      '{{ PAGE_PORTAL }}': 'pages/internal-form-portal.js',
    },
  },
  {
    // De-branded, reusable copy of "Internal Form Portal" above — no client
    // name baked in. Meant to be the starting point for the NEXT client's
    // internal form portal: copy pages/internal-forms-portal-generic.js's
    // "BRANDING / TAG PREFIX" constant to that client's naming, apply
    // matching tags to forms in Rewst, done. See CLAUDE.md's "Internal
    // Forms Portal — Generic/White-Label Template" section.
    name: 'Internal Forms Portal (Generic Template)',
    template: 'internal-forms-portal-generic-template.html',
    output:   'dist/internal-forms-portal-generic-compiled.html',
    markers: {
      '{{ CSS_THEME }}':   'src/rewst-override-tailwind.css',
      '{{ GRAPHQL_LIB }}': 'src/zip-graphql-js-lib-v3.js',
      '{{ DOM_BUILDER }}': 'src/rewst-dom-builder.js',
      '{{ PAGE_PORTAL }}': 'pages/internal-forms-portal-generic.js',
    },
  },
  {
    name: 'Customer Portal',
    template: 'customer-portal-template.html',
    output:   'dist/customer-portal-compiled.html',
    markers: {
      '{{ CSS_THEME }}':   'src/rewst-override-tailwind.css',
      '{{ GRAPHQL_LIB }}': 'src/zip-graphql-js-lib-v3.js',
      '{{ DOM_BUILDER }}': 'src/rewst-dom-builder.js',
      '{{ PAGE_PORTAL }}': 'pages/customer-portal.js',
    },
  },
  {
    name: 'Customer Portal Admin',
    template: 'customer-portal-admin-template.html',
    output:   'dist/customer-portal-admin-compiled.html',
    markers: {
      '{{ CSS_THEME }}':   'src/rewst-override-tailwind.css',
      '{{ GRAPHQL_LIB }}': 'src/zip-graphql-js-lib-v3.js',
      '{{ DOM_BUILDER }}': 'src/rewst-dom-builder.js',
      '{{ PAGE_ADMIN }}':  'pages/customer-portal-admin.js',
    },
  },
  {
    name: 'End-User Portal',
    template: 'end-user-portal-template.html',
    output:   'dist/end-user-portal-compiled.html',
    markers: {
      '{{ CSS_THEME }}':   'src/rewst-override-tailwind.css',
      '{{ GRAPHQL_LIB }}': 'src/zip-graphql-js-lib-v3.js',
      '{{ DOM_BUILDER }}': 'src/rewst-dom-builder.js',
      '{{ PAGE_PORTAL }}': 'pages/end-user-portal.js',
    },
  },
  {
    name: 'Huntress Billing Reconciliation',
    template: 'huntress-recon-template.html',
    output:   'dist/huntress-recon-compiled.html',
    markers: {
      '{{ CSS_THEME }}':   'src/rewst-override-tailwind.css',
      '{{ GRAPHQL_LIB }}': 'src/zip-graphql-js-lib-v2-optimized.js',
      '{{ DOM_BUILDER }}': 'src/rewst-dom-builder.js',
      '{{ PAGE_RECON }}':  'pages/huntress-recon.js',
    },
  },
  {
    name: 'Config Explorer',
    template: 'config-explorer-template.html',
    output:   'dist/config-explorer-compiled.html',
    markers: {
      '{{ CSS_THEME }}':    'src/rewst-override-tailwind.css',
      '{{ GRAPHQL_LIB }}':  'src/zip-graphql-js-lib-v2-optimized.js',
      '{{ DOM_BUILDER }}':  'src/rewst-dom-builder.js',
      '{{ PAGE_CONFIGS }}': 'pages/config-explorer.js',
    },
  },
  {
    name: 'IT Troubleshooting App',
    template: 'it-troubleshooting-template.html',
    output:   'dist/it-troubleshooting-compiled.html',
    markers: {
      '{{ CSS_THEME }}':          'src/rewst-override-tailwind.css',
      '{{ GRAPHQL_LIB }}':        'src/zip-graphql-js-lib-v2-optimized.js',
      '{{ DOM_BUILDER }}':        'src/rewst-dom-builder.js',
      '{{ PAGE_TROUBLESHOOT }}':  'pages/it-troubleshooting.js',
    },
  },
  {
    name: 'Billing Reconciliation',
    template: 'billing-reconciliation-template.html',
    output:   'dist/billing-reconciliation-compiled.html',
    markers: {
      '{{ CSS_THEME }}':          'src/rewst-override-tailwind.css',
      '{{ GRAPHQL_LIB }}':        'src/zip-graphql-js-lib-v2-optimized.js',
      '{{ DOM_BUILDER }}':        'src/rewst-dom-builder.js',
      '{{ PAGE_BILLING_RECON }}': 'pages/billing-reconciliation.js',
    },
  },
  {
    name: 'Autotask Billing Reconciliation',
    template: 'autotask-billing-reconciliation-template.html',
    output:   'dist/autotask-billing-reconciliation-compiled.html',
    markers: {
      '{{ CSS_THEME }}':                  'src/rewst-override-tailwind.css',
      '{{ GRAPHQL_LIB }}':                'src/zip-graphql-js-lib-v2-optimized.js',
      '{{ DOM_BUILDER }}':                'src/rewst-dom-builder.js',
      '{{ PAGE_AUTOTASK_BILLING_RECON }}': 'pages/autotask-billing-reconciliation.js',
    },
  },
  {
    name: 'HaloPSA Asset Manager',
    template: 'it-asset-manager-template.html',
    output:   'dist/it-asset-manager-compiled.html',
    markers: {
      '{{ CSS_THEME }}':          'src/rewst-override-tailwind.css',
      '{{ GRAPHQL_LIB }}':        'src/zip-graphql-js-lib-v2-optimized.js',
      '{{ DOM_BUILDER }}':        'src/rewst-dom-builder.js',
      '{{ PAGE_ASSET_MANAGER }}': 'pages/it-asset-manager.js',
    },
  },
  {
    name: 'Dispatch Manager',
    template: 'dispatch-manager-template.html',
    output:   'dist/dispatch-manager-compiled.html',
    markers: {
      '{{ CSS_THEME }}':      'src/rewst-override-tailwind.css',
      '{{ GRAPHQL_LIB }}':    'src/zip-graphql-js-lib-v2-optimized.js',
      '{{ DOM_BUILDER }}':    'src/rewst-dom-builder.js',
      '{{ DISPATCH_SHARED }}': 'src/dispatch-shared.js',
      '{{ PAGE_CAPACITY }}':  'pages/dispatch-capacity.js',
      '{{ PAGE_QUEUE }}':     'pages/dispatch-queue.js',
      '{{ PAGE_SCHEDULE }}':  'pages/dispatch-schedule.js',
      '{{ PAGE_OVERFLOW }}':  'pages/dispatch-overflow.js',
      '{{ PAGE_SETTINGS }}':  'pages/dispatch-settings.js',
    },
  },
  {
    name: 'Customer Ops Portal',
    template: 'customer-ops-portal-template.html',
    output:   'dist/customer-ops-portal-compiled.html',
    markers: {
      '{{ CSS_THEME }}':    'src/rewst-override-tailwind.css',
      '{{ PORTAL_THEME }}': 'src/customer-ops-theme.css',
      '{{ GRAPHQL_LIB }}':  'src/zip-graphql-js-lib-v2-optimized.js',
      '{{ DOM_BUILDER }}':  'src/rewst-dom-builder.js',
      '{{ PAGE_PORTAL }}':  'pages/customer-ops-portal.js',
    },
  },
];

/**
 * Guard against a recurring bug: Rewst's Jinja2 pass (see CLAUDE.md's "Rewst
 * Jinja2 Processes HTML Component Content" section) can turn REAL newlines
 * inside raw HTML text (i.e. outside <script>/<style>) into the literal
 * two-character sequence "\n", which then renders as garbled visible text
 * on screen — most commonly in the #loading-overlay boot markup, since
 * that's the one chunk of user-visible text living directly in the HTML
 * body rather than being built by JS at runtime (JS-built content is immune
 * because the JS parser reinterprets any mangled "\n" back into whitespace
 * before it reaches the DOM).
 *
 * This has bitten multiple apps in this repo already (Config Explorer,
 * then MSP Client Portal → Internal Form Portal). Fix is always the same:
 * collapse the #loading-overlay div (and everything inside it) onto one
 * line. This check catches it automatically instead of relying on someone
 * remembering to check by hand.
 *
 * Returns an array of warning strings (empty if the template is clean, or
 * has no #loading-overlay at all — not every app needs one).
 */
function checkBootOverlayNewlines(template, templateName) {
  const warnings = [];
  const startIdx = template.indexOf('<div id="loading-overlay"');
  if (startIdx === -1) return warnings; // no boot overlay in this template — nothing to check

  // Walk forward tracking <div>/</div> depth to find the matching close tag,
  // since the overlay can contain nested divs (spinner, text wrapper, etc.)
  const tagRe = /<div\b|<\/div>/g;
  tagRe.lastIndex = startIdx;
  let depth = 0;
  let endIdx = null;
  let match;
  while ((match = tagRe.exec(template))) {
    depth += match[0] === '</div>' ? -1 : 1;
    if (depth === 0) {
      endIdx = tagRe.lastIndex;
      break;
    }
  }

  const overlaySlice = template.slice(startIdx, endIdx ?? startIdx + 2000);
  const newlineCount = (overlaySlice.match(/\n/g) || []).length;
  if (newlineCount > 0) {
    warnings.push(
      `${templateName}: #loading-overlay spans ${newlineCount} line break(s). ` +
      `Rewst's Jinja2 pass can turn those into literal visible "\\n" text on screen. ` +
      `Fix: collapse the whole #loading-overlay div onto a single line (see any other *-template.html for the pattern).`
    );
  }
  return warnings;
}

function runBuild(build) {
  const templatePath = path.join(REPO_ROOT, build.template);
  const outputPath = path.join(REPO_ROOT, build.output);

  console.log(`\n▶ ${build.name}`);
  console.log(`  template: ${build.template}`);

  if (!fs.existsSync(templatePath)) {
    console.log(`  ⚠ template not found — skipping`);
    return { ok: false };
  }

  let template = fs.readFileSync(templatePath, 'utf8');
  let replacements = 0;

  const overlayWarnings = checkBootOverlayNewlines(template, build.template);
  overlayWarnings.forEach(w => console.log(`  ⚠ BOOT OVERLAY BUG RISK: ${w}`));

  for (const [marker, filePath] of Object.entries(build.markers)) {
    const fullPath = path.join(REPO_ROOT, filePath);

    if (!template.includes(marker)) {
      console.log(`    marker not in template: ${marker}`);
      continue;
    }
    if (!fs.existsSync(fullPath)) {
      console.log(`    file missing: ${filePath}`);
      continue;
    }

    const content = fs.readFileSync(fullPath, 'utf8');
    template = template.replaceAll(marker, () => content);
    console.log(`    ${marker} ← ${filePath}`);
    replacements++;
  }

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, template);

  const stats = fs.statSync(outputPath);
  const sizeKB = (stats.size / 1024).toFixed(1);
  console.log(`  ✓ wrote ${build.output}  (${replacements} replacements, ${sizeKB} KB)`);
  return { ok: true, replacements, sizeKB, overlayWarnings };
}

console.log('Building Rewst App Builder outputs…');
const results = BUILDS.map(runBuild);
const ok = results.filter(r => r.ok).length;
const allOverlayWarnings = results.flatMap(r => r.overlayWarnings || []);
console.log(`\nDone — ${ok}/${BUILDS.length} builds succeeded`);
if (allOverlayWarnings.length > 0) {
  console.log(`\n⚠ ${allOverlayWarnings.length} boot-overlay newline risk(s) found — fix before shipping:`);
  allOverlayWarnings.forEach(w => console.log(`  - ${w}`));
} else {
  console.log('✓ No boot-overlay newline risks found in any template.');
}
