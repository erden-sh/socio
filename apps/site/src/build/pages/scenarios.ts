import type { Character } from '../art.ts';
import { CASE_KEYS, PAGES, type CaseKey } from '../facts.ts';
import { icon } from '../icons.ts';
import { type Assets, escapeHtml, m, page } from '../layout.ts';

import { contact, glassButton } from './marketing.ts';

type Step = { icon: string; name: string; description: string };

interface Scenario {
    character: Character;
    name: string;
    steps: readonly Step[];
    preview: { room: string; items: readonly [string, string, string][] };
}

const SCENARIOS: Record<CaseKey, Scenario> = {
    'sales-follow-ups': {
        character: 'sebas',
        name: 'Sebas',
        steps: [
            {
                icon: 'notebook-pen',
                name: 'Capture the handoff',
                description:
                    'Put the call notes, quote, and next step together in the sales room so the deal has a clear owner.',
            },
            {
                icon: 'mail',
                name: 'Review the follow-up',
                description:
                    'Sebas turns the notes into a recap and drafts the next email. The deal owner can edit it before approving the send.',
            },
            {
                icon: 'bell-ring',
                name: 'Catch quiet deals',
                description:
                    'If a buyer goes quiet, Sebas surfaces the stalled follow-up with the context the sales lead needs.',
            },
        ],
        preview: {
            room: 'Sales follow-ups',
            items: [
                ['notebook-pen', 'Demo recap', 'Ready'],
                ['mail', 'Quote follow-up', 'Needs review'],
                ['bell-ring', 'North Group', 'Stalled'],
            ],
        },
    },
    'support-replies': {
        character: 'flake',
        name: 'Flake',
        steps: [
            {
                icon: 'book-open',
                name: 'Start with the handbook',
                description:
                    'Keep policies and previous answers in shared pages so everyone works from the same information.',
            },
            {
                icon: 'message-circle',
                name: 'Draft in your voice',
                description:
                    'Flake uses the handbook and the ticket’s context to prepare a reply your team can edit and approve.',
            },
            {
                icon: 'flag',
                name: 'Route the urgent cases',
                description:
                    'Flag exceptions for a person and hand over the thread with the details they need to respond.',
            },
        ],
        preview: {
            room: 'Support inbox',
            items: [
                ['book-open', 'Handbook checked', 'Ready'],
                ['message-circle', 'Returns reply', 'Needs review'],
                ['flag', 'Urgent ticket', 'Escalated'],
            ],
        },
    },
    'catalog-updates': {
        character: 'manny',
        name: 'Manny',
        steps: [
            {
                icon: 'file-spreadsheet',
                name: 'Bring in the supplier sheet',
                description: 'Add the latest supplier file to the same room as your current price and stock list.',
            },
            {
                icon: 'scan-search',
                name: 'Review the differences',
                description:
                    'Manny compares the lists by SKU and calls out mismatches or missing values for your team to check.',
            },
            {
                icon: 'circle-check',
                name: 'Approve the update',
                description: 'Review the proposed changes together before applying updates to your catalog.',
            },
        ],
        preview: {
            room: 'Catalog review',
            items: [
                ['file-spreadsheet', 'Supplier sheet', 'Compared'],
                ['scan-search', 'SKU mismatch', 'Flagged'],
                ['circle-check', 'Price and stock', 'Needs review'],
            ],
        },
    },
};

function caseBadge(key: CaseKey): string {
    const scenario = SCENARIOS[key];
    return `<span class="glass-chip glass-kicker">${m(scenario.character)} ${scenario.name} · ${PAGES[key].label}</span>`;
}

function caseVisual(key: CaseKey): string {
    const { character, preview } = SCENARIOS[key];
    return `<div class="glass-case-visual glass-case-${key}" aria-hidden="true">
  <div class="glass-case-window glass-panel">
    <div class="glass-window-bar">${preview.room}</div>
    ${preview.items.map(([symbol, label, state]) => `<div class="glass-case-row glass-chip">${icon(symbol)} <span>${label}</span><small>${state}</small></div>`).join('')}
  </div>
  <div class="glass-case-character glass-chip">${m(character)}</div>
</div>`;
}

export function casePreviews(): string {
    return `<section class="glass-wrap glass-section" id="cases" aria-labelledby="cases-title" data-case-switcher>
  <div class="glass-section-intro" data-section-entry>
    <h2 id="cases-title">Cases your team recognizes right away</h2>
    <p>Start with sales follow-ups, support replies, or catalog updates. Each runs in the same workspace.</p>
  </div>
  <div class="glass-case-nav glass-panel" data-section-entry role="tablist" aria-label="Use cases" hidden>
    ${CASE_KEYS.map((key, index) => `<button id="tab-${key}" type="button" role="tab" aria-controls="preview-${key}" aria-selected="${index === 0}" tabindex="${index === 0 ? 0 : -1}">${PAGES[key].label}</button>`).join('')}
  </div>
  <nav class="glass-case-nav glass-panel" data-section-entry aria-label="Use cases" data-case-fallback>
    ${CASE_KEYS.map((key) => `<a href="${PAGES[key].path}">${PAGES[key].label}</a>`).join('')}
  </nav>
  ${CASE_KEYS.map((key, index) => {
      const { path, heading, desc } = PAGES[key];
      return `<article class="glass-panel glass-case-preview glass-split" data-section-entry id="preview-${key}"${index ? ' hidden' : ''}>
    <div class="glass-case-copy">
      ${caseBadge(key)}
      <h3>${escapeHtml(heading)}</h3>
      <p>${escapeHtml(desc)}</p>
      <a class="glass-text-link" href="${path}">Explore this case ${icon('arrow-right')}</a>
    </div>
    ${caseVisual(key)}
  </article>`;
  }).join('')}
</section>`;
}

export function scenarioPage(key: CaseKey, assets: Assets): string {
    const { heading, desc, label, path } = PAGES[key];
    return page({
        key,
        active: null,
        assets,
        marketing: true,
        body: `<section class="glass-wrap glass-hero glass-split">
  <div class="glass-hero-copy">
    <a class="glass-text-link" href="/#cases">${icon('arrow-left')} All use cases</a>
    ${caseBadge(key)}
    <h1>${escapeHtml(heading)}</h1>
    <p class="glass-lede">${escapeHtml(desc)}</p>
    <div class="glass-actions">${glassButton('#contact', 'Share your process', 'arrow-right')}</div>
  </div>
  ${caseVisual(key)}
</section>

<section class="glass-wrap glass-section" aria-labelledby="workflow-title">
  <div class="glass-section-intro"><h2 id="workflow-title">How ${label.toLowerCase()} work in Socio</h2></div>
  <ol class="glass-outcomes glass-steps">
    ${SCENARIOS[key].steps
        .map(
            (step) => `<li class="glass-panel glass-outcome">
      <span class="glass-chip glass-outcome-icon">${icon(step.icon)}</span>
      <h3>${step.name}</h3><p>${step.description}</p>
    </li>`,
        )
        .join('')}
  </ol>
</section>

<section class="glass-wrap glass-section" aria-labelledby="more-cases-title">
  <div class="glass-section-intro"><h2 id="more-cases-title">Explore another case</h2></div>
  <nav class="glass-case-nav glass-panel" aria-label="Use cases">
    ${CASE_KEYS.map((other) => `<a href="${PAGES[other].path}"${PAGES[other].path === path ? ' aria-current="page"' : ''}>${PAGES[other].label}</a>`).join('')}
  </nav>
</section>

${contact()}`,
    });
}
