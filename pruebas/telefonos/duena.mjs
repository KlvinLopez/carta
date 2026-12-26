/** La dueña entra a su panel en el teléfono, como en `noche.mjs`: con el enlace que le llega a su correo (T-4.100). */
import { acceso, esperar, esperarA } from './entorno.mjs';

export async function entrarAlPanel(telefono, frente, { desde = `${frente.panel}/admin` } = {}) {
  await telefono.abrir(desde);
  await telefono.tocar({ campo: 'Tu correo' }, { plazo: 60_000 });
  await esperarA(() => telefono.tecladoALaVista(), { plazo: 5000 });
  await telefono.teclear(acceso.CORREO_DE_LA_DUENA);
  await telefono.tocar({ boton: 'Enviar enlace' });
  if (!(await esperarA(() => frente.google.enlaces.length > 0, { plazo: 20_000 }))) throw new Error('El panel no pidió el enlace del correo.');
  await esperar(500);
  // El correo de verdad trae este enlace; aquí se abre como quien lo toca en su bandeja.
  await telefono.abrir(`${frente.google.enlaces.at(-1)}?apiKey=${acceso.PROVEEDOR_FALSO.VITE_FIREBASE_API_KEY}&oobCode=codigo-1&mode=signIn&lang=es`);
  // En una pestaña nueva, que es donde lo abre un correo, el panel pide otra vez la dirección: la recuerda por pestaña.
  const pideCorreo = () => telefono.hay({ boton: 'Terminar de entrar' });
  await esperarA(async () => (await pideCorreo()) || (await telefono.hay({ texto: 'Guacamole de la casa' })), { plazo: 60_000 });
  if (await pideCorreo()) {
    await telefono.tocar({ campo: 'Tu correo' });
    await esperarA(() => telefono.tecladoALaVista(), { plazo: 5000 });
    await telefono.teclear(acceso.CORREO_DE_LA_DUENA);
    await telefono.tocar({ boton: 'Terminar de entrar' });
  }
  await telefono.textoEnLaPagina('Guacamole de la casa', { plazo: 60_000 });
  telefono.barraAbajo = true; // el panel tiene su propia barra abajo, que tapa lo que quede cerca del borde
}
