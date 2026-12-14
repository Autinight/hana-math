import { hana } from '../assets/sdk.js';
import { startDashboard } from './theme.js';
import { mountDashboardShell } from './shell.mjs';

mountDashboardShell('preview');

void startDashboard(hana, { livePreview: true });
