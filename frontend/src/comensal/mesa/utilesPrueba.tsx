import { act, screen, waitFor, within } from '@testing-library/react';
import type userEvent from '@testing-library/user-event';
import { expect, vi } from 'vitest';

import { ESPERA_TRAS_CRECER_MS } from './esperas';

/** Una página recién abierta, o que se movió sola, no atiende toques: se espera lo que tarda una persona en tocar. */
export const pasaElFreno = () =>
  act(async () => {
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(ESPERA_TRAS_CRECER_MS);
    else await new Promise((listo) => setTimeout(listo, ESPERA_TRAS_CRECER_MS));
  });

/** «Mi mesa» (o «Mi orden», sin mesa) y «Mi cuenta» son páginas: su `main`, por el título, y ya atendiendo. */
export async function paginaAbierta(nombre: string | RegExp): Promise<HTMLElement> {
  const pagina = await screen.findByRole('main', { name: nombre });
  await pasaElFreno();
  return pagina;
}
export const MI_MESA = /^(Mi mesa|Mi orden)$/;
/** El botón de la barra de abajo que lleva a «Mi mesa» o, sin mesa, a lo armado: su texto es su nombre (AC-50.7). */
export const BARRA = /^(Mi mesa|Orden confirmada|Sin pedir en esta orden|\d+ platillos?)( ·|$)/;
export const MI_CUENTA = /^(Cerrar mi cuenta|Mi cuenta|Pagar otra cuenta)$/;
/** «Ver mi orden», del detalle de un platillo, a «Mi mesa» (o «Mi orden»). */
export async function verMiOrden(u: Usuario) {
  await u.click(screen.getByRole('button', { name: /^Ver mi orden/ }));
  return paginaAbierta(MI_MESA);
}
/** La página que hay, sin esperar; `null` si lo que se ve es el menú. */
export const hayPagina = () => document.querySelector<HTMLElement>('main[data-pagina]');

type Usuario = ReturnType<typeof userEvent.setup>;
/** El toque de quien ya vio lo que hay: después de que la página cambió sola, uno inmediato no cuenta. */
export async function tocar(u: Usuario, que: Element) {
  await pasaElFreno();
  await u.click(que);
}
/** La flecha de la página, que lleva al menú o a «Mi mesa». */
export const flecha = () => within(hayPagina()!).getByRole('button', { name: /^Volver a/ });
/** Una vez la flecha, ya atendiendo la pantalla que quede. */
export async function regresar(u: Usuario) {
  await pasaElFreno(); // pudo abrirse sola hace un instante
  const antes = hayPagina()!;
  await u.click(flecha());
  // React en desarrollo asigna `window.event` al despachar y vitest lo deja puesto: lo que llegue después por la red se pintaría
  // como urgente, en otro orden que en un teléfono (`cierre-personal`, «reabierta y vuelta a cerrar»).
  (window as { event: unknown }).event = undefined;
  await waitFor(() => expect(antes).not.toBeInTheDocument());
  await pasaElFreno();
}
/** Con la flecha, hasta el menú. */
export async function alMenu(u: Usuario) {
  while (hayPagina()) await regresar(u);
}
/** La hoja de la campana, desde donde esté. */
export async function abrirCampana(u: Usuario) {
  await pasaElFreno(); // la página pudo abrirse sola hace un instante
  await u.click(screen.getByRole('button', { name: /^Pedir algo al mesero/ }));
  return screen.findByRole('dialog', { name: '¿Qué necesitas?' });
}
/** Abre la campana y toca «Llamar al mesero»; la hoja se queda abierta. */
export async function llamarAlMesero(u: Usuario) {
  const hoja = await abrirCampana(u);
  await u.click(within(hoja).getByRole('button', { name: 'Llamar al mesero' }));
  return hoja;
}

/** Las dos zonas que se anuncian en «cómo va». No llevan nombre (`ComoVa.tsx`), así que se buscan por su marca. */
export function zonaDeComoVa(cual: 'estado' | 'otras' = 'estado', donde: ParentNode = document): HTMLElement {
  const zona = donde.querySelector<HTMLElement>(`[role="status"][data-como-va="${cual}"]`);
  if (!zona) throw new Error(`No está la zona «${cual}» de cómo va`);
  return zona;
}
