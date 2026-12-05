// Dashboards (CB-452): every code a dashboards route or a block's error
// answer carries is a constant of the contract, so both clients compare
// what comes against a closed list.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import {
    blockErrorCode,
    DASHBOARD_ROUTE_CODES,
    DASHBOARD_RUN_CODES,
    type DashboardRouteCode,
    type DashboardRunCode,
} from '@socio/shared/dashboards/api';

const root = join(import.meta.dirname, '..');
const sourceOf = (dir: string): string[] =>
    existsSync(join(root, dir))
        ? readdirSync(join(root, dir)).flatMap((name) => {
              const path = join(dir, name);
              if (statSync(join(root, path)).isDirectory()) {
                  return sourceOf(path);
              }
              return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [readFileSync(join(root, path), 'utf8')] : [];
          })
        : [];

const routeCodes: DashboardRouteCode[] = Object.values(DASHBOARD_ROUTE_CODES);
const runCodes: DashboardRunCode[] = Object.values(DASHBOARD_RUN_CODES);

it('names every code once, with the values clients compare', () => {
    expect(new Set(routeCodes).size).toBe(routeCodes.length);
    expect(new Set(runCodes).size).toBe(runCodes.length);
    expect(DASHBOARD_ROUTE_CODES.conflict).toBe('dashboards.conflict');
    expect(DASHBOARD_ROUTE_CODES.flagsUnavailable).toBe('flags.unavailable');
    expect(DASHBOARD_RUN_CODES.sourceUnavailable).toBe('dashboards.source_unavailable');
    expect(DASHBOARD_RUN_CODES.queryFailed).toBe('dashboards.query_failed');
});

it('answers a block failure only with a listed run code', () => {
    for (const code of runCodes) {
        expect(blockErrorCode(code)).toBe(code);
    }
    for (const code of [
        'dataspace.query_crashed',
        'dashboards.not_found',
        '',
        'toString',
        '__proto__',
        42,
        null,
        undefined,
    ]) {
        expect(blockErrorCode(code)).toBe('dashboards.query_failed');
    }
});

it('passes through only spec runner codes the data space really sends', () => {
    const dataspace = sourceOf('src/server/dataspace').join('\n');
    const passed = runCodes.filter((code) => !code.startsWith('dashboards.'));
    expect(passed.filter((code) => !dataspace.includes(`'${code}'`))).toEqual([]);
});

it('has the dashboards server send no dashboards code outside the lists', () => {
    // The module's source (12b, 12c): every `dashboards.*` literal it holds is listed.
    const server = sourceOf('src/server/dashboards').join('\n');
    const listed = new Set<string>([...routeCodes, ...runCodes]);
    const sent = [...server.matchAll(/'(dashboards\.[a-z_]+)'/g)].map((m) => m[1]!);
    expect(sent.filter((code) => !listed.has(code))).toEqual([]);
});
