// The Locals as the web app draws them at rest, for scripts/locals/app-icon.mjs --factory: the rig's
// still pose (RigAvatar's, `idle`), not the raw art, whose far eye shows shut without it.
import { characters } from '../../packages/client/src/locals/characters';
import { Rig, scopeIds } from '../../packages/client/src/locals/rig';

declare global {
    interface Window {
        restArt: (id: string) => string;
    }
}

window.restArt = (id) => {
    const character = characters[id as keyof typeof characters];
    const host = document.createElement('div');
    host.innerHTML = scopeIds(character.svg, 'rest-');
    document.body.appendChild(host);
    const svg = host.querySelector('svg')!;
    const rig = new Rig(character, svg, 0);
    rig.setState('idle');
    rig.still();
    return svg.outerHTML;
};
