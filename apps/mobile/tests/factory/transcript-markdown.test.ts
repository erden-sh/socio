import { describe, expect, it } from 'vitest';

import { formatInlineChart } from '@socio/shared/inline-chart';

import { replyParts } from '../../src/chat/markdown';
import { deliveryFailureText } from '../../src/factory/delivery-words';
import { outsideLink, transcriptMarkdown } from '../../src/factory/transcript-markdown';

// A session's messages in Markdown (5832 feedback: marks showed raw), links to the system browser only,
// and a reply that wasn't delivered said in plain words.

describe("a session's message as Markdown", () => {
    it('keeps Markdown as it is, and every fence as code, a valid Socio chart included', () => {
        expect(transcriptMarkdown('**Done.** Opened [#245](https://github.com/x/y/pull/245).')).toBe(
            '**Done.** Opened [#245](https://github.com/x/y/pull/245).',
        );
        const chart = formatInlineChart({
            version: 1,
            kind: 'bar',
            title: 'Sales',
            description: 'Monthly totals',
            xLabel: 'Month',
            yLabel: 'Total',
            points: [
                { label: 'Jan', value: 120 },
                { label: 'Mar', value: 340 },
            ],
        });
        const source = `Run:\n\n\`\`\`sh\npnpm gate\n\`\`\`\n\nThe chart:\n\n${chart}\n\nthen`;
        // The Socio chat would draw it: the transcript keeps it as the code it is, every line of it.
        expect(replyParts(source).some((part) => part.kind === 'chart')).toBe(true);
        expect(transcriptMarkdown(source)).toBe(source);
    });

    it('never hands the renderer an image to fetch: it becomes a link', () => {
        const safe = transcriptMarkdown('Look: ![shot](https://example.com/a.png)');
        expect(safe).not.toMatch(/!\[/);
        expect(safe).toContain('[shot](https://example.com/a.png)');
    });
});

describe('where a tapped link goes', () => {
    it('opens http and https addresses', () => {
        expect(outsideLink('https://github.com/x/y/pull/1')).toBe('https://github.com/x/y/pull/1');
        expect(outsideLink(' http://example.com ')).toBe('http://example.com/');
    });

    it('opens nothing else: paths, mail, app schemes, scripts', () => {
        for (const href of [
            '/issues/CB-3',
            'mailto:a@example.com',
            'factory://x',
            'javascript:alert(1)',
            'https//x',
            '',
        ]) {
            expect(outsideLink(href), href).toBe(null);
        }
    });
});

describe('a reply the broker did not deliver', () => {
    it("says why a held message wasn't delivered, in plain words", () => {
        const text = deliveryFailureText(
            "not delivered: held at Socio Factory: needs the owner's approval in that session; it is dropped if nobody answers before the dialog expires",
        );
        expect(text).toBe(
            'Not delivered: Socio Factory asks for your OK in its terminal before it takes a message. If nobody allows it before that prompt expires, the message is dropped.',
        );
    });

    it("says when the message didn't show up in time", () => {
        expect(deliveryFailureText("not delivered: it did not appear in the session's transcript within 15 s")).toBe(
            "Not delivered: the message didn't show up in the session within 15 seconds.",
        );
    });

    it('says when there was nothing to send', () => {
        expect(deliveryFailureText('not delivered: there is no message text to look for')).toBe(
            'Not delivered: there was no text to send.',
        );
    });

    it('says not delivered when the broker gave no reason', () => {
        expect(deliveryFailureText('not delivered: undefined')).toBe(
            "Not delivered: the session didn't take the message.",
        );
        expect(deliveryFailureText('not delivered:')).toBe("Not delivered: the session didn't take the message.");
    });

    it("keeps a reason it doesn't know yet, as a sentence", () => {
        expect(deliveryFailureText('not delivered: the session is busy.')).toBe('Not delivered: the session is busy.');
    });

    it('never says a message is queued or will arrive (factory-337 defines the busy state)', () => {
        for (const detail of ["held at X: needs the owner's approval in that session; …", 'busy', 'undefined']) {
            expect(deliveryFailureText(`not delivered: ${detail}`)).not.toMatch(/queued|arrives/i);
        }
    });

    it('leaves any other failure as the broker or the app said it', () => {
        expect(deliveryFailureText('no session s-9')).toBe('no session s-9');
        expect(deliveryFailureText('Offline: the factory could not be reached.')).toBe(
            'Offline: the factory could not be reached.',
        );
    });
});
