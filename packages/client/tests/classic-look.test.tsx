// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it } from 'vitest';

import { Button, buttonVariants } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { classicClasses } from '@/components/ui/classic';

beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

const src = join(import.meta.dirname, '../src');

it('scopes the classic utilities to the Socio palette, after every other layer', () => {
    const globals = readFileSync(join(src, 'globals.css'), 'utf8');
    expect(globals).toContain(
        "@custom-variant classic (&:where(:root:not([data-theme]:not([data-theme='socio'])) *));",
    );
    expect(globals).toMatch(/@layer theme, base, legacy, editor, components, utilities, classic;/);
    expect(globals).toContain("@import './styles/classic.css' layer(classic);");
    expect(readFileSync(join(src, 'styles/classic.css'), 'utf8')).toMatch(
        /^:root:not\(\[data-theme\]:not\(\[data-theme='socio'\]\)\) \{/m,
    );
});

it("leaves out a classic class the caller's className overrides", () => {
    const tokens = 'classic:shadow-sm classic:focus-visible:ring-[3px] classic:transition-all';
    expect(classicClasses(tokens)).toBe(tokens);
    expect(classicClasses(tokens, 'shadow-none transition-colors')).toBe('classic:focus-visible:ring-[3px]');
    // Another state of the same utility doesn't replace the base one.
    expect(classicClasses(tokens, 'hover:shadow-md')).toBe(tokens);
});

it('gives Button, buttonVariants and Card their old classes under the classic variant', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
        await act(async () =>
            root.render(
                <>
                    <Button variant="destructive">Delete</Button>
                    <Card className="shadow-none">Card</Card>
                </>,
            ),
        );
        const button = host.querySelector('button')!.className.split(' ');
        // Erden UI's own classes stay for the other palettes.
        expect(button).toContain('focus-visible:outline-2');
        expect(button).toContain('classic:focus-visible:outline-none');
        expect(button).toContain('classic:focus-visible:ring-destructive/20');
        expect(button).not.toContain('classic:focus-visible:ring-ring/50');
        expect(button).toContain('classic:transition-all');
        const card = host.querySelector('[data-slot="card"]')!.className.split(' ');
        expect(card).toContain('shadow-none');
        expect(card).not.toContain('classic:shadow-sm');
        expect(card).toContain('classic:min-w-auto');
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
    const link = buttonVariants({ variant: 'outline', className: 'transition-colors' }).split(' ');
    expect(link).toContain('transition-colors');
    expect(link).not.toContain('classic:transition-all');
    expect(link).toContain('classic:focus-visible:ring-[3px]');
});
