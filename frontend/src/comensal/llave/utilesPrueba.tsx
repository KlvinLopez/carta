import { act, screen } from '@testing-library/react';
import { vi } from 'vitest';

import { CODIGO_SEMILLA, type OpcionesEntradaSimulado } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import type { Analitica } from '../analitica/cola';
import { crearAlmacenArmado, type AlmacenArmado } from '../armado/almacenArmado';
import { almacenamientoEnMemoria, montarMesa } from '../orden/utilesPrueba';
import type { TextosDelComensal } from '../textos/textosDelComensal';
import { ESPERA_DEL_AVISO_MS } from './PilaDeAvisos';
import { BARRA } from '../mesa/utilesPrueba';

export const SECRETO = 'secreto-de-prueba-aaaaaaaa';
export const CIFRAS = '482913';

/** Un almacén de lo armado con reloj propio (`avanzar` mueve los minutos que se lleva mirando el menú). */
export function almacenArmadoDePrueba() {
  let ahora = Date.parse('2026-12-18T21:00:00Z');
  const memoria = almacenamientoEnMemoria();
  const almacen = crearAlmacenArmado(() => memoria, () => ahora);
  return { almacen, pasan: (minutos: number) => (ahora += minutos * 60_000) };
}

/** Dos guacamoles armados antes de unirse (los mismos ids del menú simulado). */
export function armarDosGuacamoles(almacen: AlmacenArmado) {
  almacen.marcarVisto('la-ceiba');
  almacen.guardar('la-ceiba', {
    id: 'armado',
    estado: 'armando',
    subtotal: 290,
    items: [{ id: 'armado-1', platillo_id: PLATILLO_A, nombre: 'Guacamole de la casa', cantidad: 2, notas: null, precio_unitario: 145, subtotal: 290 }],
  });
}

/** El teléfono de quien escaneó el QR y todavía no es comensal: el servidor de la Spec 004 (`modo: 'llave'`). */
export function montarVisita(opciones: { entrada?: OpcionesEntradaSimulado; almacenArmado?: AlmacenArmado; ruta?: string; analitica?: Analitica; textos?: TextosDelComensal } = {}) {
  return montarMesa(opciones.ruta ?? `/m/${CODIGO_SEMILLA}/menu`, {
    esperarMesa: false,
    almacenArmado: opciones.almacenArmado,
    analitica: opciones.analitica,
    textos: opciones.textos,
    entrada: { modo: 'llave', ...opciones.entrada },
  });
}

export const botonUnirme = () => screen.findByRole('button', { name: 'Unirme a la mesa 7' });

/** Se une con las cifras de la llave del personal y espera a ver «Mi orden»: ya es comensal de la mesa 7. */
export async function unirseConCifras(m: Awaited<ReturnType<typeof montarVisita>>) {
  m.entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 12 });
  await m.u.click(await botonUnirme());
  await m.u.type(screen.getByLabelText('Las seis cifras de la entrada'), CIFRAS);
  await m.u.click(screen.getByRole('button', { name: 'Entrar a la mesa' }));
  await screen.findByRole('button', { name: BARRA });
}

/** Un aviso recién puesto no recibe toques (T-4.156): se espera lo que tarda una persona en tocarlo. Con relojes falsos. */
export const pasaElFrenoDelAviso = () => act(async () => void (await vi.advanceTimersByTimeAsync(ESPERA_DEL_AVISO_MS)));
