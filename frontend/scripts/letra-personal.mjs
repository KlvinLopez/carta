/**
 * Las pantallas del personal que mide `verificar-letra.mjs` (T-4.130), contra la API real y en su propio servidor.
 *
 * **Una pantalla u hoja nueva del personal entra aquí.**
 */
import { AGENTE_ANDROID, yaRecibeEnAndroid } from './avisos-de-guion.mjs';
import { ComensalHttp, PIN_DESARROLLO, PersonalDeGuion, secreto, SLUG } from './comun.mjs';

export function escenariosDelPersonal(servidor) {
  const { origen, sql } = servidor;
  const rid = sql(`select id from restaurante where slug = '${SLUG}'`);
  const platilloId = (nombre) => sql(`select id from platillo where restaurante_id = '${rid}' and nombre = '${nombre}'`);
  const mesa = (numero) => servidor.mesas().find((m) => m.numero === numero);

  const personal = async (g) => {
    const { pagina, pantalla, boton, hoja, esperarUnRato } = g;
    const medir = (nombre, abrir) => pantalla(nombre, abrir, 'body', { comensal: true });
    g.titulo('15. El personal');

    // Una mesa con comanda, otra con una llamada: la lista y el detalle traen de todo.
    const guion = await PersonalDeGuion.entrar(servidor, { persona: 'Lupita', aparato: 'Teléfono del guion' });
    const pide = await ComensalHttp.sentar(servidor, guion, mesa(1));
    await pide.agregar(platilloId('Guacamole de la casa'), 2);
    await pide.confirmar();
    const llama = await ComensalHttp.sentar(servidor, guion, mesa(2));
    const llamada = await llama.http.pedir('POST', '/llamar-mesero');
    if (llamada.estado >= 300) throw new Error(`No se pudo llamar al mesero: ${llamada.estado}`);

    const entrada = `${origen}/staff/${SLUG}`;
    const codigoALaVista = () => pagina.getByRole('img', { name: /^Código QR de / });
    await medir('el personal sin autorizar', async () => {
      await pagina.goto(entrada);
      await codigoALaVista().waitFor();
    });
    const codigo = /([2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4})/.exec(await codigoALaVista().getAttribute('aria-label'))[1];
    await servidor.aprobarAparato(secreto(codigo, 'codigo-de-aparato'), 'Teléfono de la letra');
    // Sin recargar: la pantalla que pidió el código es la que recoge la autorización.
    await pagina.getByRole('heading', { name: '¿Quién eres?' }).waitFor({ timeout: 30_000 });
    const quien = async () => {
      await pagina.goto(entrada);
      await pagina.getByRole('heading', { name: '¿Quién eres?' }).waitFor();
    };
    await medir('quién eres', quien);
    const pin = async () => {
      await quien();
      await boton('Entrar como Marisol').click();
      await pagina.getByRole('button', { name: '1', exact: true }).waitFor();
    };
    await medir('el PIN', pin);
    await medir('el aviso completo del personal', async () => {
      await quien();
      await boton('Aviso de privacidad').click();
      await hoja.getByRole('heading', { name: '1. Quién es responsable' }).waitFor();
    });
    await pin();
    for (const d of PIN_DESARROLLO) await pagina.getByRole('button', { name: d, exact: true }).click();
    await boton('Entrar').click();
    await pagina.getByRole('heading', { name: 'Mesas' }).waitFor();
    // La tarjeta de los avisos con su botón (T-4.71): el Chromium de los guiones niega siempre el permiso, y así sólo diría
    // que están bloqueados. Donde el navegador no tiene avisos (WebKit) dice eso.
    await pagina.addInitScript(() => {
      if ('Notification' in window) Object.defineProperty(Notification, 'permission', { configurable: true, get: () => 'default' });
    });
    const mesas = async () => {
      await pagina.goto(entrada);
      await pagina.getByRole('heading', { name: 'Mesas' }).waitFor();
      // Llega después que las mesas: sin esperarla se mediría sin ella.
      await pagina.getByRole('region', { name: 'Avisos en este aparato' }).waitFor();
    };
    await medir('las mesas del personal', mesas);
    const piso = (await guion.http.pedir('GET', '/mesas')).datos;
    const idDe = (numero) => piso.mesas.find((m) => m.numero === numero).id;
    const detalle = async (numero) => {
      await pagina.goto(`${entrada}/mesa/${idDe(numero)}`);
      await pagina.getByRole('heading', { name: `Mesa ${numero}`, exact: true }).waitFor();
    };
    await medir('una mesa con comanda', () => detalle(1));
    // Con la comanda en cocina sale bajo «Servida» la frase que dice cuándo tocarla (AC-13.8).
    const pedida = (await guion.http.pedir('GET', '/comandas')).datos.comandas.find((c) => c.mesa_id === idDe(1));
    const atendida = await guion.http.pedir('POST', `/comandas/${pedida.id}/atender`);
    if (atendida.estado >= 300) throw new Error(`No se pudo atender la comanda: ${atendida.estado}`);
    await medir('una mesa con la comanda en cocina', async () => {
      await detalle(1);
      await pagina.getByText('Tócalo cuando la lleves a la mesa.').waitFor();
    });
    await medir('una mesa con una llamada', () => detalle(2));
    // «Pedidos» (T-4.154): la comanda de la mesa 1, en cocina, con su mesa delante.
    await medir('pedidos', async () => {
      await mesas();
      await boton(/^Pedidos/).click();
      await pagina.getByRole('heading', { name: 'Pedidos' }).waitFor();
      await pagina.getByText('Tócalo cuando la lleves a la mesa.').waitFor();
    });
    await medir('dar entrada', async () => {
      await detalle(3);
      await boton('Dar entrada').click();
      await hoja.getByLabel(/^Cifras de la llave: /).waitFor();
    });
    await medir('agotado', async () => {
      await mesas();
      await boton('Agotado').click();
      // Con una ficha abierta: los alérgenos y qué lleva también crecen (T-4.83).
      await hoja.getByRole('button', { name: 'Mole negro de Oaxaca', exact: true }).click();
      await hoja.getByText('pregunta en la cocina').waitFor();
      // Lo que se desplaza se mide entero y desde arriba: con la lista abajo, sus filas saldrían «encima» del título.
      await hoja.evaluate((h) => (h.querySelector('header').nextElementSibling.scrollTop = 0));
    });
    await medir('el turno', async () => {
      await mesas();
      await boton('Turno').click();
      await pagina.getByRole('heading', { name: 'Turno de hoy' }).waitFor();
    });
    // Ya activados en un Android, la tarjeta guarda los dos renglones de la batería bajo su botón (T-4.126): se mide
    // recogida y abierta. Va al final: el teléfono simulado se queda puesto en esta página.
    await pagina.addInitScript(yaRecibeEnAndroid, AGENTE_ANDROID);
    await pagina.route('**/api/v1/op/avisos/este', (ruta) => ruta.fulfill({ json: { recibe: true, llave_publica: 'AAAA' } }));
    const conAvisos = async () => {
      await mesas();
      await boton('¿Tarda en avisar?').waitFor();
    };
    await medir('las mesas del personal, con avisos en un Android', conAvisos);
    await medir('las mesas del personal, con lo de la batería abierto', async () => {
      await conAvisos();
      // La tarjeta que acaba de llegar no atiende el primer toque.
      await esperarUnRato();
      await boton('¿Tarda en avisar?').click();
      await pagina.getByText(/Batería → Sin restricciones/).waitFor();
    });
  };

  return [personal];
}
