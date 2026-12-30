/** Lo que comparten las pruebas de «Yo pago la de Ana» (T-4.53). */
import { act, screen, within } from '@testing-library/react';

import { ErrorApi } from '../../compartido/http';
import { CODIGO_SEMILLA } from '../../mocks/servicioEntradaSimulado';
import { MI_CUENTA, paginaAbierta, tocar } from '../mesa/utilesPrueba';
import { abrirMiOrden, avanzar, montarMesa } from '../orden/utilesPrueba';

export const RUTA = `/m/${CODIGO_SEMILLA}/menu`;
export const sinRed = () => new ErrorApi(0, 'SIN_RED', 'Sin red.');
export const SEGUIMOS = 'No nos llegó la respuesta. Seguimos intentando que la cuenta de Ana pase a la tuya.';

export type Mesa = Awaited<ReturnType<typeof montarMesa>>;

export const CERVEZAS = [{ nombre: 'Cerveza', cantidad: 2, importeCentavos: 13000 }];

/** El personal dejó la cuenta de alguien en la mesa: se sienta, se le pone nombre y queda «flotante» con lo que pidió. */
export function dejarCuenta(m: Mesa, alias = 'Ana', platillos = CERVEZAS): string {
  let id = '';
  act(() => {
    const quien = m.entrada.sentarOtro();
    id = quien.id;
    m.entrada.fijarMiembro(id, { alias });
    m.cuenta.dejarEnLaMesa({ miembroId: id, alias, color: quien.color_avatar, platillos });
  });
  return id;
}
export const tarjeta = (dentro: HTMLElement = document.body) => within(dentro).findByRole('region', { name: 'Cuentas que quedaron en la mesa' });
export const sinTarjeta = () => screen.queryByRole('region', { name: 'Cuentas que quedaron en la mesa' });
export const paginaCuenta = (nombre: string | RegExp = MI_CUENTA) => paginaAbierta(nombre);
export const llamadasDeTomar = (m: Mesa) => m.cuenta.llamadas.filter((l) => l.metodo === 'tomarCuenta').map((l) => l.argumentos);
export const botonDeTomar = (nombre = 'Ana') => screen.getByRole('button', { name: new RegExp(`^Yo pago la de ${nombre}`) });

/** «Mi mesa» → «Cerrar mi cuenta». */
export async function abrirCerrarMiCuenta(m: Mesa) {
  const orden = await abrirMiOrden(m.u);
  await m.u.click(within(orden).getByRole('button', { name: 'Cerrar mi cuenta' }));
  return paginaCuenta();
}
/** De la tarjeta a la confirmación, y ya pasado el enfriamiento de lo recién abierto. */
export async function elegirLaDe(m: Mesa, nombre = 'Ana') {
  await tocar(m.u, await screen.findByRole('button', { name: `Yo pago la de ${nombre}` }));
  const hoja = await paginaCuenta('Pagar otra cuenta');
  within(hoja).getByRole('heading', { name: `¿Pagas tú la cuenta de ${nombre}?` });
  await avanzar(700);
  return hoja;
}
/** El toque que paga, en la confirmación. */
export const pagar = async (m: Mesa, nombre = 'Ana') => m.u.click(botonDeTomar(nombre));
