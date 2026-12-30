import { layout, route } from '@react-router/dev/routes';

export default layout('modules/erden/gate.route.tsx', { id: 'module:erden' }, [
    route('erden', 'modules/erden/Projects.route.tsx', { id: 'erden' }),
    route('erden/:id', 'modules/erden/Project.route.tsx', { id: 'erden:project' }),
]);
