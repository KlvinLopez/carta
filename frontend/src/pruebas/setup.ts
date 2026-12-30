import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

import { olvidarIntentos } from '../admin/gestion/intentos';
import { textosDelComensal } from '../comensal/textos/textosDelComensal';

// Los textos legales sin publicar, como hoy: ninguna prueba los pide a la red. La que los quiera publicados pone los suyos
// con `ContextoTextos` (`mocks/textosSimulados.ts`).
if (typeof window !== 'undefined') {
  textosDelComensal.pedir(async () => ({ publicados: false, en_revision: false, aviso: null, al_unirse: null, bajo_la_nota: null }));
}

afterEach(() => {
  cleanup();
  if (typeof window !== 'undefined') olvidarIntentos(); // lo que una prueba dejó en duda no es de la siguiente (T-4.134)
});
