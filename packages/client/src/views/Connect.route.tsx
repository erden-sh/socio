import type { LoaderFunctionArgs } from 'react-router';

import { routeI18n } from '../i18n/page-i18n';

import { ConnectAgent } from './ConnectAgent';

/** `/connect`'s words, inlined (route-namespaces.json): the consent screen's scope list. */
export async function loader({ context }: LoaderFunctionArgs) {
    return { i18n: await routeI18n(context, 'connect') };
}

/** `/connect`: an agent's consent screen (CB-90); the shell signs in first. */
export default function ConnectRoute() {
    return <ConnectAgent />;
}
