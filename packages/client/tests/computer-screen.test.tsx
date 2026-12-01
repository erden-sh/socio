// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

// The first screenshot never comes: the view stays as it is before one.
vi.mock('../src/lib/api', () => ({ api: vi.fn(() => new Promise(() => {})) }));
import { ComputerScreen } from '../src/modules/computers/ComputerScreen';

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

// How a computer step ended (a nonzero exit, a stop) is the trace's now
// (CB-72): packages/client/tests/turn-trace-ui.test.tsx.
it('labels the live view as current, with no image before the first screenshot', async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(<ComputerScreen dotId="scout" dotName="Scout" onExpand={() => {}} />));
    expect(host.textContent).toContain('Current browser view');
    expect(host.textContent).toContain('Connecting to computer…');
    expect(host.querySelector('button')?.getAttribute('aria-label')).toBe('Expand Scout’s computer');
    expect(host.querySelector('img')).toBeNull();
    await act(async () => root.unmount());
    host.remove();
});

it('renders nothing on the server: its words load on demand', () => {
    expect(renderToStaticMarkup(<ComputerScreen dotId="scout" dotName="Scout" />)).toBe('');
});
