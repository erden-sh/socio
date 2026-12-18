import { SUPPORT_EMAIL } from '../facts.ts';
import { icon } from '../icons.ts';
import { m } from '../layout.ts';

export function glassButton(href: string, label: string, symbol: string): string {
    return `<a class="glass-button" href="${href}">${label} ${icon(symbol)}</a>`;
}

export function contact(): string {
    const email = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('A process to improve with Socio')}`;
    return `<section class="glass-wrap glass-section" id="contact" aria-labelledby="contact-title">
  <div class="glass-contact glass-split">
    <div class="glass-contact-copy" data-section-entry>
      <h2 id="contact-title">Tell us what work is piling up for your team.</h2>
      <p>Built for founders and sales leads at 5–100 person companies. Bring one real process you want to fix and let’s map it out in 15 minutes.</p>
      <div class="glass-contact-crew">${m('manny')}${m('sebas')}${m('mingo')}${m('flake')}</div>
    </div>
    <div class="glass-panel glass-contact-card" data-section-entry>
      <form data-process-form method="post" hidden aria-describedby="process-note">
        <div class="glass-field">
          <label for="process">What work is piling up today?</label>
          <textarea id="process" name="process" rows="2" required maxlength="1000" placeholder="e.g. Sales follow-ups after demos"></textarea>
        </div>
        <div class="glass-field">
          <label for="process-email">Your email</label>
          <input id="process-email" name="email" type="email" autocomplete="email" required maxlength="254" placeholder="you@company.com">
        </div>
        <button class="glass-button" type="submit">Open email draft ${icon('arrow-right')}</button>
        <p id="process-note">Review and send the draft from your email app.</p>
      </form>
      <a class="glass-email-link" href="${email}" data-process-email>Email us about your process</a>
    </div>
  </div>
</section>`;
}
