import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import PLANNER from '@socio/i18n/locales/en-US/planner.json';
import { createReactI18n } from '@socio/i18n/react';
import { installPluginBridge } from '@socio/plugin-ui';

import '../../globals.css';

import './planner.css';
import { readInitialState } from './api';
import { App } from './App';

// The page's words. The host doesn't tell an extension's page the person's
// language yet, so it shows en-US, the planner's own copy of its words.
createReactI18n({ locale: 'en-US', resources: { 'en-US': { planner: PLANNER } }, namespaces: ['planner'] });

installPluginBridge();

const root = document.getElementById('root');
if (root) {
    createRoot(root).render(
        <StrictMode>
            <App initial={readInitialState()} />
        </StrictMode>,
    );
}
