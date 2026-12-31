import { layout, route } from '@react-router/dev/routes';

export default layout('modules/dashboards/gate.route.tsx', { id: 'module:dashboards' }, [
    route('dashboards', 'modules/dashboards/Dashboards.route.tsx', { id: 'dashboards' }),
    route('dashboards/new', 'modules/dashboards/Editor.route.tsx', { id: 'dashboards:new' }),
    route('dashboards/metrics', 'modules/dashboards/Metrics.route.tsx', { id: 'dashboards:metrics' }),
    route('metrics/:id', 'modules/dashboards/Metric.route.tsx', { id: 'dashboards:metric' }),
    route('dashboards/:id', 'modules/dashboards/Dashboard.route.tsx', { id: 'dashboards:dashboard' }),
    route('dashboards/:id/review', 'modules/dashboards/Review.route.tsx', { id: 'dashboards:review' }),
    route('dashboards/:id/compare', 'modules/dashboards/Compare.route.tsx', { id: 'dashboards:compare' }),
    route('metrics/:id/newer-parts', 'modules/dashboards/NewerParts.route.tsx', { id: 'dashboards:newer-parts' }),
    route('dashboards/:id/edit', 'modules/dashboards/Editor.route.tsx', { id: 'dashboards:edit' }),
]);
