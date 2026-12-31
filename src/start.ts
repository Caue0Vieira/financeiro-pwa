import { afterFirstDrawing } from './opening';

// Only this runs at once: the app is heavy and, run together, it holds back the opening's first frame.
// Its files are already on the way (vite.config.ts puts them in the page).
void afterFirstDrawing(document).then(() => import('./main'));
