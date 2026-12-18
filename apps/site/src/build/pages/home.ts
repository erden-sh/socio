import type { Character } from '../art.ts';
import { ORIGIN, PAGES, PUBLISHER } from '../facts.ts';
import { icon } from '../icons.ts';
import { type Assets, m, page } from '../layout.ts';

import { contact, glassButton } from './marketing.ts';
import { casePreviews } from './scenarios.ts';

const TEAM: readonly [Character, string, string][] = [
    ['sebas', 'Sebas', 'Sales follow-ups'],
    ['flake', 'Flake', 'Support replies'],
    ['manny', 'Manny', 'Catalog &amp; lists'],
    ['lino', 'Lino', 'Daily digest'],
    ['mingo', 'Mingo', 'Scheduling'],
    ['rulo', 'Rulo', 'Fast handoffs'],
    ['iggy', 'Iggy', 'Backlog triage'],
    ['rosy', 'Rosy', 'Docs &amp; filing'],
];

const OUTCOMES = [
    [
        'route',
        'A clear process',
        'Every lead, ticket, or catalog change has one visible home: who owns it, what’s missing, and what’s next.',
    ],
    [
        'sparkles',
        'Less busywork',
        'Your socios draft replies, clean lists, and prepare updates. Your team reviews and approves the work.',
    ],
    [
        'bell-ring',
        'Spot stalls early',
        'When a follow-up goes cold or a request stalls, the lead can see what’s stuck and step in.',
    ],
] as const;

function approvalDemo(): string {
    return `<aside class="glass-panel glass-demo" aria-label="Example sales room" data-approval-demo data-marketing-example>
  <div class="glass-window-bar">
    <span>Room · Sales follow-ups</span>
    <span class="glass-alert-tag">1 bottleneck</span>
  </div>
  <div class="glass-demo-alert">
    ${icon('triangle-alert')}
    <div>
      <div class="glass-demo-meta"><strong>Stalled opportunity</strong><span>5 days ago</span></div>
      <p>North Group opened the quote three times without replying. Sebas drafted a follow-up.</p>
    </div>
  </div>
  <div class="glass-demo-message">
    <span class="glass-chip glass-demo-avatar">${m('sebas')}</span>
    <div>
      <div class="glass-demo-author"><strong>Sebas</strong><span>Sales teammate</span></div>
      <p>I summarized Tuesday’s call and wrote a short follow-up to move this deal forward.</p>
      <div class="glass-chip glass-approval">
        <div class="glass-demo-meta"><span>To: Sofia at North Group</span><span class="glass-approval-state"><span class="glass-approval-check">${icon('circle-check')}</span><span role="status" data-approval-status>Needs approval</span></span></div>
        <p class="glass-approval-draft" data-approval-draft>Hi Sofia, here’s the recap with the launch dates we discussed on Tuesday. Does Thursday at 10:00 AM work?</p>
        <div class="glass-actions" data-approval-actions hidden>
          <button class="glass-button" type="button" data-approve>${icon('send')} Approve &amp; send</button>
          <button class="glass-button glass-chip" type="button" data-adjust-tone aria-pressed="false">Adjust tone</button>
        </div>
        <small>Interactive example · No email is sent</small>
      </div>
    </div>
  </div>
</aside>`;
}

/** Structured data for search: the publisher and the app. A data block, not a script, so the CSP allows it. */
export function jsonLd(): string {
    const data = [
        {
            '@context': 'https://schema.org',
            '@type': 'Organization',
            name: PUBLISHER,
            url: ORIGIN,
            logo: `${ORIGIN}/apple-touch-icon.png`,
        },
        {
            '@context': 'https://schema.org',
            '@type': 'SoftwareApplication',
            name: 'Socio',
            url: ORIGIN,
            description: PAGES.home.desc,
            applicationCategory: 'BusinessApplication',
            operatingSystem: 'Web, iOS, Android',
            publisher: { '@type': 'Organization', name: PUBLISHER },
        },
    ];
    return `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>\n`;
}

export const home = (assets: Assets) =>
    page({
        key: 'home',
        active: 'product',
        assets,
        marketing: true,
        headExtra: jsonLd(),
        body: `<section class="glass-wrap glass-hero glass-split">
  <div class="glass-hero-copy">
    <span class="glass-chip glass-kicker">${icon('droplet')} For 5–100 person teams · Sales &amp; ops</span>
    <h1>Stop losing deals and hours to repetitive work.</h1>
    <p class="glass-lede">Give your team a clear process, take busywork off their plate, and see where work is getting stuck so you can step in on time.</p>
    <div class="glass-actions">
      ${glassButton('#contact', 'Tell us what’s piling up', 'arrow-right')}
      <a class="glass-button glass-chip" href="#cases">See real cases</a>
    </div>
    <ul class="glass-benefits">
      ${['Clear process', 'Ask before sending', 'Early stall alerts'].map((benefit) => `<li>${icon('circle-check')} ${benefit}</li>`).join('')}
    </ul>
  </div>
  ${approvalDemo()}
</section>

<section class="glass-wrap glass-section" id="features" aria-labelledby="outcomes">
  <div class="glass-section-intro" data-section-entry>
    <h2 id="outcomes">Why teams switch how they work</h2>
    <p>Keep daily work flowing in one calm, transparent space without chasing every update.</p>
  </div>
  <div class="glass-outcomes">
    ${OUTCOMES.map(
        ([symbol, title, description]) => `<article class="glass-panel glass-outcome" data-section-entry>
      <span class="glass-chip glass-outcome-icon">${icon(symbol)}</span>
      <h3>${title}</h3><p>${description}</p>
    </article>`,
    ).join('')}
  </div>
</section>

${casePreviews()}

<section class="glass-wrap glass-section" id="socios" aria-labelledby="socios-title">
  <div class="glass-section-intro" data-section-entry>
    <h2 id="socios-title">New teammates for the repetitive work</h2>
    <p>Each socio has a clear job and works in the open where your team can see.</p>
  </div>
  <div class="glass-team">
    ${TEAM.map(
        ([id, name, role]) => `<article class="glass-panel glass-teammate" data-section-entry data-socio="${id}">
      ${m(id)}<div><h3>${name}</h3><p>${role}</p></div>
    </article>`,
    ).join('')}
  </div>
</section>

${contact()}`,
    });
