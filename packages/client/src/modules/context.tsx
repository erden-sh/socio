import { createContext, useContext, useMemo, type ReactNode } from 'react';

import { useTranslation } from '@socio/i18n/react';

import { useShell } from '../shell/shell-context';

import { slotEntries, toolRenderers } from './derive';
import { clientModules } from './registry';
import type { ClientModule, ModuleContext, ModuleNamespaces, ModuleT, SlotName, SlotProps } from './types';

/**
 * The module list the shell derives its sidebar, launcher, palette and
 * slots from. The app uses the registry (the default); tests wrap the
 * router in `ModulesProvider` to add modules.
 */
const ModulesContext = createContext<readonly ClientModule[]>(clientModules);

export function ModulesProvider({ modules, children }: { modules: readonly ClientModule[]; children: ReactNode }) {
    return <ModulesContext.Provider value={modules}>{children}</ModulesContext.Provider>;
}

export const useModules = () => useContext(ModulesContext);

/**
 * Asks for the root's `modules` only, typed for `modules.details` too:
 * Home inlines that one and the palette loads it on demand, so no other
 * page fetches the descriptions it never shows.
 */
const MODULE_NAMESPACES = ['modules'] as unknown as ModuleNamespaces;

/**
 * The `t` the modules' words go through (`ModuleContext.t`): a new one
 * when the language changes, so the sidebar, header, Home and palette
 * follow it.
 */
export function useModuleT(): ModuleT {
    return useTranslation(MODULE_NAMESPACES).t;
}

/** The module context for the signed-in user, from the shell, with `useModuleT`'s `t`. */
export function useModuleContext(): ModuleContext {
    const { admin, workspace, state, configured, homeDot } = useShell();
    const t = useModuleT();
    return useMemo(
        () => ({ admin, workspace, state, configured, homeDot, t }),
        [admin, workspace, state, configured, homeDot, t],
    );
}

/**
 * A slot's contributions from the modules this user may use. Modules
 * contribute through their manifest's `slots`; the slot's owner renders
 * them without knowing who they are.
 */
export function useSlot<Name extends SlotName>(name: Name) {
    const modules = useModules();
    const context = useModuleContext();
    return useMemo(() => slotEntries(modules, context, name), [modules, context, name]);
}

/**
 * The modules' tool renderers (see `ToolRenderer`). Not filtered by who may
 * use a module: the server decides who gets its tools.
 */
export function useToolRenderers() {
    const modules = useModules();
    return useMemo(() => toolRenderers(modules), [modules]);
}

/** Renders every contribution to a slot with the slot's props. */
export function Slot<Name extends SlotName>({ name, props }: { name: Name; props: SlotProps[Name] }) {
    const entries = useSlot(name);
    return entries.map(({ key, Component }) => <Component key={key} {...props} />);
}
