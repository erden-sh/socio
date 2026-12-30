// The site's one script, bundled by Vite and loaded with `defer` on every page. It only wires
// the cookie choice and the marketing interactions. Vite emits the imported stylesheet beside it.
import '../styles/site.css';
import { pickStorage, startConsent } from './consent';
import { startMarketing } from './marketing';
import { startMarketingMotion } from './marketing-motion';

// Reading window.localStorage itself can throw (storage blocked): pickStorage falls back to memory.
startConsent(
    document,
    pickStorage(() => window.localStorage),
    new Date(),
);

startMarketing(document);
startMarketingMotion(document);
