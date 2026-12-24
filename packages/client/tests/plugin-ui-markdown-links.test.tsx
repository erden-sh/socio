// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';

import { BlockMarkdown } from '@socio/plugin-ui/blocks';

// CB-543: a link in a plugin's Markdown block that leaves the workspace
// opens in a new tab with no opener and no referrer; a workspace path
// stays in the tab; any other scheme is dropped.
it('gives outside links rel noopener noreferrer and a new tab, and drops other schemes', () => {
    const html = renderToStaticMarkup(
        <BlockMarkdown
            text={
                '[docs](https://docs.example.com/x) [deal](/spaces/1) [plain](http://docs.example.com/) [bad](javascript:alert(1))'
            }
        />,
    );
    expect(html).toContain('<a href="https://docs.example.com/x" target="_blank" rel="noopener noreferrer">docs</a>');
    expect(html).toContain('<a href="/spaces/1">deal</a>');
    expect(html).not.toContain('http://docs.example.com/');
    expect(html).not.toContain('javascript:');
});
