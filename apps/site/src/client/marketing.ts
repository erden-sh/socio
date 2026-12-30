function startCaseSwitcher(section: HTMLElement): void {
    const tablist = section.querySelector<HTMLElement>('[role="tablist"]');
    const fallback = section.querySelector<HTMLElement>('[data-case-fallback]');
    if (!tablist || !fallback) {
        return;
    }

    const pairs = [...tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]')].flatMap((tab) => {
        const panel = section.ownerDocument.getElementById(tab.getAttribute('aria-controls') ?? '');
        return panel ? [{ tab, panel }] : [];
    });

    function select(index: number): void {
        if (pairs[index]?.tab.getAttribute('aria-selected') === 'true') {
            return;
        }
        section.dataset.caseChanged = '';
        pairs.forEach(({ tab, panel }, position) => {
            const selected = index === position;
            tab.setAttribute('aria-selected', String(selected));
            tab.tabIndex = selected ? 0 : -1;
            panel.hidden = !selected;
        });
    }

    pairs.forEach(({ tab, panel }, index) => {
        panel.setAttribute('role', 'tabpanel');
        panel.setAttribute('aria-labelledby', tab.id);
        panel.tabIndex = 0;
        tab.addEventListener('click', () => select(index));
        tab.addEventListener('keydown', (event) => {
            let target: number;
            switch (event.key) {
                case 'ArrowLeft':
                    target = (index + pairs.length - 1) % pairs.length;
                    break;
                case 'ArrowRight':
                    target = (index + 1) % pairs.length;
                    break;
                case 'Home':
                    target = 0;
                    break;
                case 'End':
                    target = pairs.length - 1;
                    break;
                default:
                    return;
            }
            event.preventDefault();
            select(target);
            pairs[target]?.tab.focus();
        });
    });
    tablist.hidden = false;
    fallback.hidden = true;
}

function startApprovalDemo(demo: HTMLElement): void {
    const actions = demo.querySelector<HTMLElement>('[data-approval-actions]');
    const approve = demo.querySelector<HTMLButtonElement>('[data-approve]');
    const tone = demo.querySelector<HTMLButtonElement>('[data-adjust-tone]');
    const status = demo.querySelector<HTMLElement>('[data-approval-status]');
    const draft = demo.querySelector<HTMLElement>('[data-approval-draft]');
    if (!actions || !approve || !tone || !status || !draft) {
        return;
    }

    const original = draft.textContent;
    tone.addEventListener('click', () => {
        const adjusted = tone.getAttribute('aria-pressed') !== 'true';
        tone.setAttribute('aria-pressed', String(adjusted));
        draft.textContent = adjusted
            ? 'Hello Sofia, I’ve included the launch dates we discussed on Tuesday. Would Thursday at 10:00 AM suit your team?'
            : original;
    });
    approve.addEventListener(
        'click',
        () => {
            status.textContent = 'Sent in demo';
            demo.dataset.approved = '';
            approve.setAttribute('aria-disabled', 'true');
            tone.disabled = true;
        },
        { once: true },
    );
    actions.hidden = false;
}

export function startMarketing(root: Document): void {
    const switcher = root.querySelector<HTMLElement>('[data-case-switcher]');
    if (switcher) {
        startCaseSwitcher(switcher);
    }
    const demo = root.querySelector<HTMLElement>('[data-approval-demo]');
    if (demo) {
        startApprovalDemo(demo);
    }
    const form = root.querySelector<HTMLFormElement>('[data-process-form]');
    const email = root.querySelector<HTMLAnchorElement>('[data-process-email]');
    if (form && email) {
        form.addEventListener('submit', (event) => {
            event.preventDefault();
            const fields = new FormData(form);
            const body = `Process to improve:\r\n${fields.get('process')}\r\n\r\nReply email: ${fields.get('email')}`;
            window.location.href = `${email.href}&body=${encodeURIComponent(body)}`;
        });
        form.hidden = false;
    }
}
