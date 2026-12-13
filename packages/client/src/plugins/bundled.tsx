import type { ComponentType, LazyExoticComponent } from 'react';

/**
 * Pages of the plugins this build ships to run inside Socio (`mode:
 * 'bundled'`), by plugin id. Each is its own chunk, loaded only when a
 * person opens an installed one; the server decides who may. None today:
 * the calendar, the only one, was removed (dataset views' calendar layout
 * replaces it).
 */
export const bundledPluginPages: Record<string, LazyExoticComponent<ComponentType>> = {};
