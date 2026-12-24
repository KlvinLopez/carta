import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app';
import type { Auth, browserPopupRedirectResolver as DelSdk } from 'firebase/auth';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { resolverSinEspera } from './resolver';

// Aquí el SDK es el de verdad (sin red): si una versión nueva cambia lo interno en que se apoya `resolver.ts`, falla.
// En Node, `firebase/auth` es otro archivo, sin ventanas: se carga por su ruta el que va al navegador.
const requerir = createRequire(import.meta.url);
const paquete = createRequire(requerir.resolve('firebase/auth')).resolve('@firebase/auth/package.json');
const { browserPopupRedirectResolver, getRedirectResult, initializeAuth, inMemoryPersistence, onIdTokenChanged } = (await import(
  /* @vite-ignore */ join(dirname(paquete), 'dist', 'esm', 'index.js')
)) as typeof import('firebase/auth');

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const ESCRITORIO = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

const apps: FirebaseApp[] = [];
function conNavegador(agente: string, resolver: unknown): Auth {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agente);
  const app = initializeApp({ apiKey: 'k', authDomain: 'p.firebaseapp.com', projectId: 'p', appId: 'a' }, `prueba-${apps.length}`);
  apps.push(app);
  return initializeAuth(app, { persistence: inMemoryPersistence, popupRedirectResolver: resolver as typeof DelSdk });
}
const primeraSesion = (auth: Auth) => new Promise((listo) => onIdTokenChanged(auth, listo));
const deGoogle = () => [...document.querySelectorAll('script')].filter((s) => s.src.startsWith('https://apis.google.com/'));

afterEach(async () => {
  vi.restoreAllMocks();
  document.head.replaceChildren();
  sessionStorage.clear();
  await Promise.all(apps.splice(0).map(deleteApp));
});

describe('el panel no espera a Google para abrir (SDK de verdad)', () => {
  it('control: con el resolver del SDK, en un teléfono, la sesión no llega hasta que cargue Google', async () => {
    const auth = conNavegador(IPHONE, browserPopupRedirectResolver);
    const quien = await Promise.race([primeraSesion(auth), new Promise((r) => setTimeout(() => r('esperando'), 300))]);
    expect(quien).toBe('esperando');
    expect(deGoogle()).toHaveLength(1);
    deGoogle()[0].dispatchEvent(new Event('error')); // el SDK recuerda la carga en curso: se cierra para las demás
  });

  // @ac AC-43.15
  it('en un teléfono la sesión llega sin pedir nada a Google, también al preguntar por la redirección', async () => {
    const { resolver } = resolverSinEspera(browserPopupRedirectResolver);
    const auth = conNavegador(IPHONE, resolver);
    expect(await primeraSesion(auth)).toBeNull();
    expect(await getRedirectResult(auth)).toBeNull();
    expect(deGoogle()).toHaveLength(0);
  });

  it('`preparar` carga lo de Google en un teléfono, y si no llega termina igual', async () => {
    const { resolver, preparar } = resolverSinEspera(browserPopupRedirectResolver);
    const auth = conNavegador(IPHONE, resolver);
    await primeraSesion(auth);
    const listo = preparar(auth, 5_000);
    await vi.waitFor(() => expect(deGoogle()).toHaveLength(1));
    deGoogle()[0].dispatchEvent(new Event('error'));
    await expect(listo).resolves.toBe(false);
  });

  // @ac AC-43.15
  it('si el archivo de Google llega y nunca avisa que cargó, `preparar` termina al vencer su plazo', async () => {
    const { resolver, preparar } = resolverSinEspera(browserPopupRedirectResolver);
    const auth = conNavegador(IPHONE, resolver);
    await primeraSesion(auth);
    const listo = preparar(auth, 50);
    await vi.waitFor(() => expect(deGoogle()).toHaveLength(1));
    deGoogle()[0].dispatchEvent(new Event('load'));
    await expect(listo).resolves.toBe(false);
    deGoogle()[0].dispatchEvent(new Event('error')); // un fallo tardío no deja un rechazo suelto
  });

  it('en la computadora no adelanta nada: Google se carga al tocar, como siempre', async () => {
    const { resolver, preparar } = resolverSinEspera(browserPopupRedirectResolver);
    const auth = conNavegador(ESCRITORIO, resolver);
    await primeraSesion(auth);
    await expect(preparar(auth, 50)).resolves.toBe(true);
    expect(deGoogle()).toHaveLength(0);
  });

  it('un resolver que ya no fuera una clase se usa tal cual', async () => {
    const raro = { opaco: true };
    const { resolver, preparar } = resolverSinEspera(raro);
    expect(resolver).toBe(raro);
    await expect(preparar({}, 50)).resolves.toBe(true);
  });
});
