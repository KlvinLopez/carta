/**
 * El robot sin modelo (T-4.68): maneja el teléfono **por el mismo servidor MCP** que usará el visitante y prueba la
 * herramienta entera, gratis. Él sí mira la página para saber dónde tocar (es la prueba, no el visitante).
 *
 * Del mesero recorre la mesa completa: PIN, dar entrada, enseñar la pantalla, atender y servir, la llamada, los pagos
 * y la mesa limpia. De los demás, sólo que llegan a su primera pantalla y que su mundo arranca.
 */
import { esperarA, PIN_DESARROLLO } from '../../frontend/scripts/comun.mjs';

export function cliente(url) {
  let id = 0;
  return async function rpc(method, params) {
    id += 1;
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
    const cuerpo = await r.json();
    if (cuerpo.error) throw new Error(cuerpo.error.message);
    return cuerpo.result;
  };
}

export async function correrRobot({ mundo, mcp, personaje }) {
  const rpc = cliente(mcp.url);
  const { telefono } = mundo;
  const llamar = async (name, args = {}) => {
    const r = await rpc('tools/call', { name, arguments: args });
    const texto = r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    oido.push(...texto.split('\n'));
    return r;
  };
  const oido = [];
  await rpc('initialize', { protocolVersion: '2025-03-26' });
  const { tools } = await rpc('tools/list', {});

  const p = telefono.principal;
  async function tocar(localizador) {
    await localizador.waitFor({ timeout: 20_000 });
    await localizador.scrollIntoViewIfNeeded();
    await telefono.asentar();
    const caja = await localizador.boundingBox();
    await llamar('tocar', { x: Math.round(caja.x + caja.width / 2), y: Math.round(caja.y + caja.height / 2) });
  }
  const boton = (nombre, donde = p) => donde.getByRole('button', typeof nombre === 'string' ? { name: nombre, exact: true } : { name: nombre });
  /** Espera «mirando»: un paso de `esperar` cada tanto, como haría quien aguarda. */
  async function aguardar(condicion, que, segundos = 3, veces = 20) {
    for (let i = 0; i < veces; i += 1) {
      if (await esperarA(condicion, { plazo: 500 })) return;
      await llamar('esperar', { segundos });
    }
    throw new Error(`El robot esperaba ${que} y no llegó.`);
  }
  const hay = (localizador) => async () => (await localizador.count()) > 0 && (await localizador.first().isVisible());

  await llamar('mirar');
  if (personaje.mundo === 'atiende') await mesa();
  else if (personaje.mundo === 'cena') {
    await aguardar(async () => oido.some((l) => l.includes('número es')), 'el número del mesero');
    const cifras = oido.find((l) => l.includes('número es')).split('número es')[1].replace(/\D/g, '');
    await tocar(boton(/^Unirme a la mesa \d+$/));
    await tocar(p.getByLabel('Las seis cifras de la entrada'));
    await llamar('escribir', { texto: cifras });
    await tocar(boton('Entrar a la mesa', p.getByRole('dialog')));
    await aguardar(hay(boton(/^Mi mesa · /)), 'estar en la mesa');
    const antes = await p.evaluate(() => window.scrollY);
    await llamar('deslizar', { direccion: 'abajo' });
    if (!((await p.evaluate(() => window.scrollY)) > antes)) throw new Error('El robot deslizó y la pantalla no se movió.');
  } else {
    // La dueña pide su enlace; quien se lo «abre» es el mundo.
    await tocar(p.locator('#correo-acceso'));
    await llamar('escribir', { texto: 'duena@ejemplo.com' });
    await tocar(boton('Enviar enlace'));
    await aguardar(hay(p.getByRole('heading', { name: 'Menú', exact: true })), 'entrar al panel');
  }
  await llamar('dudar', { duda: 'Prueba del robot: la captura de una duda.' });
  await llamar('terminar', { queria: 'probar la herramienta', logrado: 'si', resumen: 'recorrido del robot' });

  async function mesa() {
    await tocar(boton(`Entrar como ${personaje.personal}`));
    for (const digito of PIN_DESARROLLO) await tocar(boton(digito));
    await tocar(boton('Entrar'));
    await tocar(boton(/^Mesa 5, /));
    const detalle = p.locator('section[aria-label="Mesa 5"]');
    await tocar(boton('Dar entrada', detalle));
    await p.getByRole('dialog', { name: 'Mesa 5: dar entrada' }).getByRole('group', { name: /^Cifras de la llave: / }).waitFor();
    await llamar('ensenar');
    await aguardar(async () => (await p.locator('[data-miembro]').count()) >= 2, 'que entraran los dos');
    await tocar(boton('Listo', p.getByRole('dialog', { name: 'Mesa 5: dar entrada' })));

    // La comanda y la llamada, en cualquier orden.
    const comanda = detalle.locator('[aria-label="Comanda 1"]');
    await aguardar(hay(boton('Atender', comanda)), 'la comanda');
    await tocar(boton('Atender', comanda));
    await aguardar(async () => (await boton('Servida', comanda).count()) > 0, 'poder servirla');
    await llamar('esperar', { segundos: 1 });
    await tocar(boton('Servida', comanda));
    // La llamada se atiende en la lista de mesas, que el detalle tapa.
    await tocar(boton('← Mesas'));
    await aguardar(hay(boton('Atender la llamada de la mesa 5')), 'la llamada');
    await tocar(boton('Atender la llamada de la mesa 5'));
    await tocar(boton(/^Mesa 5, /));
    await aguardar(async () => (await boton(/^Validar el pago de /).count()) >= 2, 'las dos cuentas', 5, 30);
    for (let i = 0; i < 2; i += 1) {
      await tocar(boton(/^Validar el pago de /).first());
      const hoja = p.getByRole('dialog', { name: /^Validar el pago de / });
      await hoja.waitFor();
      await llamar('esperar', { segundos: 1 });
      await tocar(boton(/^Sí, cobré /, hoja));
      await aguardar(async () => !(await hoja.isVisible()), 'que se cerrara la hoja del pago');
    }
    await aguardar(hay(boton('Mesa limpia', detalle)), 'poder limpiar la mesa');
    await tocar(boton('Mesa limpia', detalle));
    await tocar(boton('Sí, está limpia', p.getByRole('dialog')));
    await llamar('esperar', { segundos: 3 });
  }

  return { herramientas: tools.map((t) => t.name), consumo: null, corte: null };
}
