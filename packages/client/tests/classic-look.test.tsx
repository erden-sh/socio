// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it } from 'vitest';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { ClassicLook } from '@/components/ui/classic';

beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

const src = join(import.meta.dirname, '../src');

it('puts the classic parts Erden UI draws itself in a layer after the utilities, under the Socio palette', () => {
    const globals = readFileSync(join(src, 'globals.css'), 'utf8');
    expect(globals).toMatch(/@layer theme, base, legacy, editor, components, utilities, classic;/);
    expect(globals).toContain("@import './styles/classic.css' layer(classic);");
    expect(readFileSync(join(src, 'styles/classic.css'), 'utf8')).toMatch(
        /^:root:not\(\[data-theme\]:not\(\[data-theme='socio'\]\)\) \{/m,
    );
});

async function render(tree: ReactNode, classic?: boolean) {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () =>
        root.render(classic === undefined ? tree : <ClassicLook.Provider value={classic}>{tree}</ClassicLook.Provider>),
    );
    const html = host.innerHTML;
    const classes = (selector: string) => host.querySelector(selector)!.className.split(' ');
    const result = { html, classes };
    await act(async () => root.unmount());
    host.remove();
    return result;
}

it('gives Button and Card their old classes under the Socio palette, the caller last', async () => {
    const tree = (
        <>
            <Button variant="destructive">Delete</Button>
            <Card className="shadow-none md:shadow-md">Card</Card>
        </>
    );
    const { html } = await render(tree);
    const host = document.createElement('div');
    host.innerHTML = html;
    const button = host.querySelector('button')!.className.split(' ');
    expect(button).toContain('focus-visible:outline-none');
    expect(button).not.toContain('focus-visible:outline-2');
    expect(button).toContain('focus-visible:ring-destructive/20');
    expect(button).toContain('transition-all');
    const card = host.querySelector('[data-slot="card"]')!.className.split(' ');
    expect(card).not.toContain('shadow-sm');
    expect(card.slice(-2)).toEqual(['shadow-none', 'md:shadow-md']);
    expect(card).toContain('min-w-auto');
});

it("leaves Erden UI's classes alone under other palettes", async () => {
    const { html } = await render(<Button>Save</Button>, false);
    expect(html).toContain('focus-visible:outline-2');
    expect(html).not.toContain('focus-visible:ring-[3px]');
});

it("draws the indeterminate checkbox with Socio's check, not Erden UI's minus", async () => {
    const socio = await render(<Checkbox checked="indeterminate" />);
    expect(socio.html).toContain('lucide-check');
    expect(socio.html).not.toContain('lucide-minus');
    expect(socio.html).not.toContain('data-[state=indeterminate]');
    const glass = await render(<Checkbox checked="indeterminate" />, false);
    expect(glass.html).toContain('lucide-minus');
});
