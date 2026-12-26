// Las otras pantallas que leen por su cuenta y se quedan con su aviso de fallo puesto (T-4.95, punto 3). No es una prueba del
// producto: anota lo que pasa hoy, una hora con la línea sana después de una lectura que falla. Para correrla:
//
//   cp docs/plan/perf/2026-12-26-suena-una-vez/otras-lecturas.test.tsx frontend/src/personal/
//   cd frontend && SALIDA=<archivo.jsonl> npx vitest run src/personal/otras-lecturas.test.tsx
//   rm src/personal/otras-lecturas.test.tsx
import { appendFileSync } from 'node:fs';

import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { abrirMiOrden, montarMesa as montarComensal } from '../comensal/orden/utilesPrueba';
import { ErrorApi } from '../compartido/http';
import { CODIGO_SEMILLA } from '../mocks/servicioEntradaSimulado';
import type { OpSimulado } from '../mocks/servicioOpSimulado';
import { avanzar, montar, montarMesa, ocultar } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  ocultar(false);
});
afterEach(() => vi.useRealTimers());

const ocupado = () => new ErrorApi(503, 'SERVICIO_OCUPADO', 'x');
const anotar = (fila: { pantalla: string; aviso: string; alPrincipio: boolean; trasUnaHora: boolean; lecturas: number }) =>
  process.env.SALIDA && appendFileSync(process.env.SALIDA, `${JSON.stringify(fila)}\n`);
const seVe = (aviso: string) => screen.queryByText(aviso) !== null;
async function unaHoraSana(op: OpSimulado) {
  for (let i = 0; i < 120; i++) {
    op.linea.latir(op.etagMesas());
    await avanzar(30_000);
  }
}

it('el detalle de la mesa (personal y panel del dueño)', async () => {
  const aviso = 'No pudimos actualizar esta mesa. Seguimos intentando.';
  const { op } = await montarMesa(2, (o) => void o.abrirMesa(2, [{ alias: 'Ana', consumo: 48000 }]));
  await avanzar(1000);
  op.fallarSiguiente('mesa', ocupado());
  op.crearComanda(2);
  await avanzar(100);
  const [alPrincipio, antes] = [seVe(aviso), op.cuantas('mesa')];
  await unaHoraSana(op);
  anotar({ pantalla: 'El detalle de la mesa', aviso, alPrincipio, trasUnaHora: seVe(aviso), lecturas: op.cuantas('mesa') - antes });
  expect(alPrincipio).toBe(true);
});

it('la pestaña Turno del capitán', async () => {
  const aviso = 'No pudimos hacerlo. Inténtalo de nuevo en un momento.';
  const { op, u } = await montar({ rol: 'capitan' });
  await avanzar(1000);
  op.fallarSiguiente('resumen', ocupado());
  await u.click(screen.getByRole('button', { name: 'Turno' }));
  await avanzar(100);
  const [alPrincipio, antes] = [seVe(aviso), op.cuantas('resumen')];
  await unaHoraSana(op);
  anotar({ pantalla: 'La pestaña «Turno» del capitán', aviso, alPrincipio, trasUnaHora: seVe(aviso), lecturas: op.cuantas('resumen') - antes });
  expect(alPrincipio).toBe(true);
});

it('la cuenta del comensal, con su hoja abierta', async () => {
  const aviso = 'No pudimos completar la acción. Inténtalo de nuevo.';
  const { u, cuenta, entrada } = await montarComensal(`/m/${CODIGO_SEMILLA}/menu`);
  await u.click(within(await abrirMiOrden(u)).getByRole('button', { name: 'Cerrar mi cuenta' }));
  await screen.findByRole('dialog', { name: 'Cerrar mi cuenta' });
  await avanzar(1000);
  cuenta.fallarUnaVez('obtener', ocupado());
  const lecturas = () => cuenta.llamadas.filter((l) => l.metodo === 'obtener').length;
  act(() => entrada.fijarFase('armando'));
  await avanzar(200);
  const [alPrincipio, antes] = [seVe(aviso), lecturas()];
  for (let i = 0; i < 60; i++) await avanzar(60_000);
  anotar({ pantalla: 'La hoja de la cuenta del comensal, todavía sin cerrar', aviso, alPrincipio, trasUnaHora: seVe(aviso), lecturas: lecturas() - antes });
  expect(alPrincipio).toBe(true);
});
