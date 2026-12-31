#!/usr/bin/env node
/**
 * Capturas de la entrada del comensal (T-2.4) contra el servicio simulado, a 390×844 con
 * deviceScaleFactor 2. No es parte de la CI.
 *
 *   node frontend/scripts/capturas-comensal.mjs [carpeta-de-salida]
 *
 * Como `capturas-admin.mjs`: levanta Vite con una página temporal (`captura-comensal.html` +
 * `captura-comensal.tsx`, que se borran al terminar) y usa Playwright. Genera: bienvenida,
 * alias-edicion, mesa-invalida, mesa-llena, sesion-cerrada, sin-conexion, error-generico, sin-lugar
 * («No pudimos guardar tu lugar»), cargando; y el menú (T-2.5): menu-inicio (con «Top 3 del chef»),
 * menu-lista (más abajo), menu-busqueda, menu-sin-resultados, menu-filtros (hoja), menu-filtrado
 * (con un alérgeno descartado), menu-agotado, menu-cargando y menu-limite (429); y la hoja de filtros
 * en horizontal (844×390), en un teléfono bajo (375×568) y con el texto al 200 %. Detalle del platillo
 * (T-2.6): detalle-foto (con calorías y picante), detalle-ilustracion, detalle-agotado,
 * detalle-no-encontrado, detalle-cargando, detalle-horizontal (844×390) y detalle-zoom200. T-2.7:
 * menu-copia-sin-conexion (la última copia guardada, sin mesa) y menu-banner-sin-conexion (sin red, menú fresco).
 *
 * T-3.15 (cuenta, propina y «ya estás en la mesa»), en 375×667 y 820×1180: cuenta-checkout, cuenta-cerrada (para
 * enseñar al mesero), cuenta-pagada, cuenta-pendientes, ajustes, rechazo-otra-mesa (con «Cambiarme a esta mesa»),
 * rechazo-otra-mesa-con-deuda (con «Llamar a mi mesero»), rechazo-otra-mesa-solo-seguir (`puede_cambiarse` y
 * `puede_llamar` falsos: sólo «Seguir»), rechazo-cerrando, fuera-de-la-mesa y mi-orden-no-voy; fallan con scroll
 * horizontal o con un control tocable de menos de 44 px.
 *
 * T-4.57 (la cuenta que cierra el personal se abre sola): cierre-antes (la hoja de la orden con un platillo sin confirmar)
 * y cierre-solo (lo que ve el comensal cuando Marisol la cierra en ese momento, con «Llamar al mesero»), en las mismas medidas.
 *
 * T-4.24 (la llave de la mesa, Spec 004), con el servidor simulado en modo llave, en 375×667 y 820×1180:
 * llave-viendo (el menú sin unirse, con lo armado), llave-viendo-cerrado (fuera de horario), llave-unirme (las seis
 * casillas), llave-unirme-error («Ese código no es»), llave-unirme-llena y llave-unirme-cerrando (T-4.45), llave-agregar (QR y cifras de «Agregar a alguien»), llave-avisos
 * («Entró Comensal 2» y «¿Lo sacamos?»), llave-pantalla (el destino del QR de una llave, \`/m/llave#…\`) y llave-sin-pase;
 * mismas comprobaciones de 44 px y de desbordes.
 *
 * T-4.45 («Cambiarme a esta mesa», AC-34.6), en las mismas dos medidas y con las mismas comprobaciones: la persona sigue en la
 * mesa 7, escanea la 8 y toca el botón. cambio-llena, cambio-cerrando, cambio-codigo («Ese código no es»), cambio-vencida (las
 * cifras de una llave que ya no vale), cambio-llave (su QR), cambio-con-deuda, cambio-limite, cambio-sin-confirmar (no llega
 * la respuesta), cambio-sin-saber (a los tres minutos), cambio-llave-sin-saber (lo mismo con el QR de la llave, tras «Ver mi
 * mesa») y cambio-sin-mesa (la 7 ya se había cerrado: el menú de la 8 con la hoja «Unirme» y el motivo).
 *
 * T-4.53 («Yo pago la de Ana»), en 320×568, 375×667 y 820×1180, con nombres largos: mesa-en-mi-orden, mesa-al-cerrar,
 * mesa-confirmar-largo, mesa-mismo-nombre, mesa-confirmar, mesa-total-cambiado, mesa-sin-respuesta,
 * mesa-sin-respuesta-tarjeta, mesa-dejada-de-pagar, mesa-si-paso, mesa-si-paso-menu, mesa-pagada,
 * mesa-ya-la-paga, mesa-ya-cerre y mesa-ya-pague; fallan además si algo de la hoja se sale a lo ancho.
 *
 * T-4.65 («La leen tu mesa y el personal.» bajo cada nota para la cocina), en 320×568 y 375×667: nota-en-la-mesa-uno,
 * nota-en-la-mesa-varios, nota-antes-de-unirse-uno y nota-antes-de-unirse-varios; falla además si un campo no se describe
 * con la frase, si dos la comparten, o si la frase se corta, se parte o queda encima del campo.
 *
 * T-4.91 («Dice "sin queso": pregunta»), a 320 y 390 px y con la letra al 100 % y al 200 %: pregunta-menu, pregunta-filtros
 * (la hoja, con «Alérgenos que evitas»), pregunta-platillo-una, pregunta-platillo-cinco y pregunta-platillo-agotado; más
 * pregunta-platillo-cinco-bajo (320×568 al 200 %, donde no caben y se recorren). Que quepan lo mide `verificar-textos.mjs`.
 *
 * También **comprueba** y sale con código ≠ 0 si: algún control tocable del menú o de la hoja mide menos
 * de 44 px de alto, el botón «Ver N platillos» queda fuera de la ventana al abrir la hoja, o el detalle del platillo
 * se desborda a lo ancho (también apaisado y al 200 %).
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { abrirMiCuenta, abrirMiMesa, abrirNavegador, campana, ESPERA_DE_LA_PAGINA_MS, volverAlMenu, BARRA } from './comun.mjs';

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const salida = resolve(process.argv[2] ?? join(tmpdir(), 'capturas-comensal'));
mkdirSync(salida, { recursive: true });
const { createServer } = await import(pathToFileURL(join(frontend, 'node_modules', 'vite', 'dist', 'node', 'index.js')).href);

// La frase del aviso de copia se lee del componente: si cambia su texto, el script no se desfasa (T-2.7).
const FRASE_COPIA = /copia: '([^']+)'/.exec(readFileSync(join(frontend, 'src', 'comensal', 'entrada', 'AvisoConexion.tsx'), 'utf8'))?.[1];
if (!FRASE_COPIA) throw new Error('No encuentro el texto del aviso de copia en AvisoConexion.tsx');
const AVISO_COPIA = new RegExp(FRASE_COPIA.slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

// Fuera de `frontend/src` y de lo que otros guiones copian (`construccion.mjs` copia todo `frontend/` menos `node_modules`
// y `dist`): con la página ahí, una copia a la vez fallaba con ENOENT al borrarse (T-4.137).
const carpetaDelGuion = join(frontend, 'node_modules', '.guiones', 'comensal');
const html = join(carpetaDelGuion, 'captura-comensal.html');
const tsx = join(carpetaDelGuion, 'captura-comensal.tsx');

const limpiar = () => {
  rmSync(carpetaDelGuion, { recursive: true, force: true });
};
// Ctrl-C también deja el repositorio como estaba.
process.on('SIGINT', () => {
  limpiar();
  process.exit(130);
});
let servidor;
let navegador;
try {
  mkdirSync(carpetaDelGuion, { recursive: true });
  writeFileSync(
    html,
    '<!doctype html><html lang="es"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>captura</title></head><body><div id="app"></div><script type="module" src="./captura-comensal.tsx"></script></body></html>',
  );
  writeFileSync(
    tsx,
    `import '../../../src/compartido/tokens.css';
  import '../../../src/compartido/base.css';
  import { createRoot } from 'react-dom/client';
  import { PantallaEntrada } from '../../../src/comensal/entrada/PantallaEntrada';
  import { Menu } from '../../../src/comensal/menu/Menu';
  import { PlatilloVista } from '../../../src/comensal/platillo/Platillo';
  import { CODIGO_SEMILLA, crearServicioEntradaSimulado, errorSimulado, MIEMBRO_EN_LA_OTRA, SESION_DE_LA_OTRA } from '../../../src/mocks/servicioEntradaSimulado';
  import { crearMenuSemilla, crearServicioMenuSimulado } from '../../../src/mocks/servicioMenuComensalSimulado';
  import { crearServicioPlatilloSimulado } from '../../../src/mocks/servicioPlatilloSimulado';
  import { analiticaSimulada } from '../../../src/mocks/analiticaSimulada';
  import { MemoryRouter, Route, Routes } from 'react-router-dom';
  import { SesionMesa } from '../../../src/comensal/SesionMesa';
  import { crearServicioOrdenSimulado, PLATILLO_A, PLATILLO_B } from '../../../src/mocks/servicioOrdenSimulado';
  import { crearServicioCuentaSimulado } from '../../../src/mocks/servicioCuentaSimulado';
  import { ErrorApi } from '../../../src/compartido/http';
  window.__ErrorApi = ErrorApi;
  import { crearAlmacenArmado } from '../../../src/comensal/armado/almacenArmado';
  import { PantallaLlave } from '../../../src/comensal/llave/PantallaLlave';
  
  const p = new URLSearchParams(location.search).get('p');
  const idDe = (nombre) => crearMenuSemilla().categorias.flatMap((c) => c.platillos).find((x) => x.nombre === nombre).id;
  if (p && (p.startsWith('t315-') || p.startsWith('t453-'))) {
    // T-3.15: cuenta, propina, rechazos al entrar y «ya no estás en la mesa».
    const modo = p.slice(5);
    const analitica = analiticaSimulada();
    const detalles = { mesa_numero: 7, restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' } };
    const rechazo = {
      // T-4.16 (AC-34.1): con y sin puede_cambiarse; el código de la mesa 7 sólo es para «Seguir en la mesa 7».
      'rechazo-otra-mesa': new ErrorApi(409, 'YA_EN_OTRA_MESA', 'Ya estás en la mesa 7 de La Ceiba.', { ...detalles, puede_cambiarse: true }, 'r', null),
      'rechazo-otra-mesa-solo-seguir': new ErrorApi(409, 'YA_EN_OTRA_MESA', 'Ya estás en la mesa 7 de La Ceiba.', { ...detalles, puede_cambiarse: false, puede_llamar: false, }, 'r', null),
      'rechazo-otra-mesa-con-deuda': new ErrorApi(409, 'YA_EN_OTRA_MESA', 'Ya estás en la mesa 7 de La Ceiba.', { ...detalles, puede_cambiarse: false, }, 'r', null),
      'rechazo-cerrando': new ErrorApi(409, 'MESA_CERRANDO_CUENTA', 'Esta mesa está cerrando su cuenta.', detalles, 'r', null),
    }[modo];
    const opciones = { linea: { modo: 'normal' }, ...(rechazo ? { errores: { entrar: rechazo } } : {}), ...(modo === 'fuera-de-la-mesa' ? { errores: { estado: errorSimulado(403, 'FUERA_DE_LA_MESA') } } : {}) };
    const entrada = crearServicioEntradaSimulado({ ...opciones, ocupados: 2 });
    window.__sim = entrada;
    const orden = crearServicioOrdenSimulado({ alCambiar: (o) => entrada.fijarMiOrden(o) });
    const cuenta = crearServicioCuentaSimulado({ alCambiar: (c) => { if (c.estado === 'pidiendo') orden.reabrirCuenta(); else orden.cerrarCuenta(); entrada.fijarFase(c.estado === 'pagada' ? 'pagada' : c.estado === 'cuenta_cerrada' ? 'cuenta_cerrada' : 'armando'); }, pendientesSinConfirmar: modo === 'cuenta-pendientes' ? 1 : 0, alCambiarMesa: (cuentas) => entrada.fijarCuentasEnLaMesa(cuentas) });
    // T-4.53: alguien dejó su cuenta en la mesa (la sienta, la nombra y la deja «flotante»).
    window.__cuenta = cuenta;
    window.__dejar = (alias, platillos) => { const q = entrada.sentarOtro(); entrada.fijarMiembro(q.id, { alias }); cuenta.dejarEnLaMesa({ miembroId: q.id, alias, color: q.color_avatar, platillos }); return q.id; };
    window.__cierraElPersonal = () => cuenta.cerrarPorPersonal('Marisol', null);
    window.__armaUnPlatillo = () => orden.servicio.agregar(PLATILLO_A, 1, null);
    if (modo === 'cuenta-cerrada' || modo === 'cuenta-pagada') void cuenta.servicio.cerrar(7200, null);
    if (modo === 'cuenta-pagada') void cuenta.servicio.cerrar(7200, null).then(() => cuenta.validarPago('Marisol'));
    if (modo === 'mi-orden-no-voy' || modo === 'cuenta-checkout' || modo === 'ajustes') void 0;
    const almacenPropina = { leer: () => (modo === 'cuenta-checkout' ? 15 : null), guardar: () => undefined, olvidar: () => undefined };
    const ruta = '/m/' + CODIGO_SEMILLA + (modo.startsWith('rechazo') || modo === 'fuera-de-la-mesa' ? '' : '/menu');
    createRoot(document.getElementById('app')!).render(
      <MemoryRouter initialEntries={[ruta]}>
        <Routes>
          <Route path="/m/:codigo/*" element={<SesionMesa codigo={CODIGO_SEMILLA} servicio={entrada.servicio} servicioMenu={crearServicioMenuSimulado().servicio} servicioPlatillo={crearServicioPlatilloSimulado().servicio} servicioOrden={orden.servicio} servicioCuenta={cuenta.servicio} almacenPropina={almacenPropina} analitica={analitica} />} />
        </Routes>
      </MemoryRouter>,
    );
  } else if (p && p.startsWith('t424-')) {
    // T-4.24: la llave de la mesa. El servidor simulado va en modo llave: escanear sólo ve la mesa y a la mesa se une con la llave.
    const modo = p.slice(5);
    const analitica = analiticaSimulada();
    const entrada = crearServicioEntradaSimulado({ modo: 'llave', linea: { modo: 'normal' }, abierto: modo !== 'viendo-cerrado' });
    entrada.darLlave({ cifras: '482913', secreto: 'secreto-de-prueba-aaaaaaaa', cupo: 12 });
    window.__sim = entrada;
    window.__rechazarUnion = (codigo: string) => entrada.fallarUnaVez('unirse', errorSimulado(409, codigo));
    const orden = crearServicioOrdenSimulado({ alCambiar: (o) => entrada.fijarMiOrden(o) });
    const almacenArmado = crearAlmacenArmado();
    almacenArmado.limpiar();
    if (modo.startsWith('viendo') || modo.startsWith('unirme')) {
      almacenArmado.marcarVisto('la-ceiba');
      almacenArmado.guardar('la-ceiba', { id: 'armado', estado: 'armando', subtotal: 330, items: [
        { id: 'armado-1', platillo_id: PLATILLO_A, nombre: 'Guacamole de la casa', cantidad: 1, notas: null, precio_unitario: 145, subtotal: 145 },
        { id: 'armado-2', platillo_id: PLATILLO_B, nombre: 'Tostadas de atún', cantidad: 1, notas: null, precio_unitario: 185, subtotal: 185 },
      ] });
    }
    if (modo === 'pantalla-llave') {
      createRoot(document.getElementById('app')!).render(
        <MemoryRouter initialEntries={['/m/llave']}>
          <Routes>
            <Route path="/m/llave" element={<PantallaLlave servicio={entrada.servicio} almacenArmado={almacenArmado} />} />
          </Routes>
        </MemoryRouter>,
      );
    } else {
      createRoot(document.getElementById('app')!).render(
        <MemoryRouter initialEntries={[modo === 'sin-pase' ? '/m/mesa' : '/m/' + CODIGO_SEMILLA + '/menu']}>
          <Routes>
            <Route path="/m/:codigo/*" element={<SesionMesa codigo={modo === 'sin-pase' ? null : CODIGO_SEMILLA} servicio={entrada.servicio} servicioMenu={crearServicioMenuSimulado().servicio} servicioPlatillo={crearServicioPlatilloSimulado().servicio} servicioOrden={orden.servicio} almacenArmado={almacenArmado} analitica={analitica} />} />
          </Routes>
        </MemoryRouter>,
      );
    }
  } else if (p && p.startsWith('t445-')) {
    // T-4.45: el pase del teléfono es de la mesa 7 y escanea la 8 (o abre el QR de su llave).
    const modo = p.slice(5);
    const analitica = analiticaSimulada();
    const entrada = crearServicioEntradaSimulado({ modo: 'llave', numeroMesa: 8, otraMesa: { numero: 7 }, ocupados: modo === 'llena' ? 12 : 2, linea: { modo: 'normal' } });
    entrada.darLlave({ cifras: '482913', secreto: 'secreto-de-prueba-aaaaaaaa', cupo: 4 });
    window.__sim = entrada;
    localStorage.setItem('carta:invitado:v1', JSON.stringify({ miembro: MIEMBRO_EN_LA_OTRA, sesion: SESION_DE_LA_OTRA }));
    window.__antesDelCambio = () => {
      if (modo === 'cerrando') entrada.cerrarCuentaDeLaMesa();
      if (modo === 'codigo') entrada.fallarUnaVez('unirse', errorSimulado(409, 'CODIGO_INCORRECTO'));
      if (modo === 'vencida' || modo === 'llave') entrada.vencerLlave();
      if (modo === 'con-deuda') entrada.conCargosPorPagar('Tienes platillos por servir.');
      if (modo === 'limite') entrada.fallarUnaVez('unirse', errorSimulado(429, 'DEMASIADAS_PETICIONES'));
      if (modo === 'llave-sin-saber') entrada.perderRespuesta();
      if (modo === 'sin-mesa') (entrada.cerrarLaOtra(), entrada.fallarUnaVez('unirse', errorSimulado(409, 'CODIGO_INCORRECTO')));
      if (modo === 'sin-confirmar' || modo === 'sin-saber') for (let i = 0; i < 9; i += 1) entrada.fallarUnaVez('unirse', errorSimulado(503, 'SERVICIO_OCUPADO'));
    };
    const almacenArmado = crearAlmacenArmado();
    almacenArmado.limpiar();
    createRoot(document.getElementById('app')!).render(
      <MemoryRouter initialEntries={[modo.startsWith('llave') ? '/m/llave' : '/m/' + CODIGO_SEMILLA + '/menu']}>
        <Routes>
          <Route path="/m/llave" element={<PantallaLlave servicio={entrada.servicio} almacenArmado={almacenArmado} />} />
          <Route path="/m/:codigo/*" element={<SesionMesa codigo={CODIGO_SEMILLA} servicio={entrada.servicio} servicioMenu={crearServicioMenuSimulado().servicio} servicioPlatillo={crearServicioPlatilloSimulado().servicio} servicioOrden={crearServicioOrdenSimulado().servicio} almacenArmado={almacenArmado} analitica={analitica} />} />
        </Routes>
      </MemoryRouter>,
    );
  } else if (p && p.startsWith('t491-')) {
    // T-4.91: con filtros puestos, lo que hay que preguntar en la tarjeta y al abrir el platillo.
    const modo = p.slice(5);
    const menu = crearMenuSemilla();
    const [primero, segundo, tercero] = menu.categorias.flatMap((c) => c.platillos);
    const cinco = { nombre: 'Pad thai vegano', descripcion: 'Fideo de arroz, tofu y cacahuate; sin huevo ni salsa de pescado', alergenos: [] };
    Object.assign(primero, cinco, { disponible: modo !== 'agotado' });
    Object.assign(segundo, { nombre: 'Pastel de la casa', descripcion: 'Pastel sin huevo ni queso', alergenos: [] });
    Object.assign(tercero, { nombre: 'Latte', descripcion: 'Leche de almendra +$10', alergenos: [], disponible: true });
    const alergenos = modo === 'una' ? ['lacteos'] : ['gluten', 'lacteos', 'huevo', 'cacahuate', 'pescado', 'soya'];
    const analitica = analiticaSimulada();
    const entrada = crearServicioEntradaSimulado({ linea: { modo: 'normal' } });
    const orden = crearServicioOrdenSimulado({ alCambiar: (o) => entrada.fijarMiOrden(o) });
    if (modo === 'fallo') orden.fallarUnaVez('agregar', errorSimulado(0, 'SIN_RED'));
    const ruta = '/m/' + CODIGO_SEMILLA + (modo === 'menu' ? '/menu' : '/platillo/' + (modo === 'una' ? segundo : primero).id);
    createRoot(document.getElementById('app')!).render(
      <MemoryRouter initialEntries={[ruta]}>
        <Routes>
          <Route path="/m/:codigo/*" element={<SesionMesa codigo={CODIGO_SEMILLA} servicio={entrada.servicio} servicioMenu={crearServicioMenuSimulado({ menu }).servicio} servicioPlatillo={crearServicioPlatilloSimulado({ menu }).servicio} servicioOrden={orden.servicio} almacenFiltros={{ leer: () => ({ alergenos, etiquetas: [] }), guardar: () => undefined }} analitica={analitica} />} />
        </Routes>
      </MemoryRouter>,
    );
  } else if (p && p.startsWith('orden-')) {
    // Mi orden (T-3.5): la mesa completa con el servicio de orden simulado. \`orden-detalle\` = detalle del platillo con el pie fijo;
    // \`orden-hoja\` = la hoja con mi orden y las rondas; \`orden-hoja-12\` = la mesa llena (12 avatares).
    const entrada = crearServicioEntradaSimulado({ linea: { modo: 'normal' }, ocupados: p === 'orden-hoja-12' ? 11 : 2 });
    const orden = crearServicioOrdenSimulado({ alCambiar: (o) => entrada.fijarMiOrden(o) });
    if (p.startsWith('orden-hoja')) {
      void orden.servicio.agregar(PLATILLO_A, 2, 'Sin cebolla').then(() => orden.servicio.agregar(PLATILLO_B, 1, null));
      entrada.fijarComandas([{ id: '00000000-0000-4000-8000-0000000c0001', secuencia: 1, estado: 'atendida', creada_en: '2026-11-30T20:15:00Z' }]);
    }
    const ruta = p === 'orden-detalle' ? '/m/' + CODIGO_SEMILLA + '/platillo/' + PLATILLO_A : '/m/' + CODIGO_SEMILLA + '/menu';
    const analitica = analiticaSimulada();
    createRoot(document.getElementById('app')!).render(
      <MemoryRouter initialEntries={[ruta]}>
        <Routes>
          <Route path="/m/:codigo/*" element={<SesionMesa codigo={CODIGO_SEMILLA} servicio={entrada.servicio} servicioMenu={crearServicioMenuSimulado().servicio} servicioPlatillo={crearServicioPlatilloSimulado().servicio} servicioOrden={orden.servicio} analitica={analitica} />} />
        </Routes>
      </MemoryRouter>,
    );
  } else if (p && p.startsWith('platillo-')) {
    // Detalle del platillo (T-2.6): con foto (y calorías), con ilustración, agotado, no encontrado, cargando.
    const chiles = idDe('Chiles rellenos de queso');
    const nombre = { 'platillo-foto': 'Chiles rellenos de queso', 'platillo-ilustracion': 'Churros con chocolate', 'platillo-agotado': 'Pescado a la veracruzana', 'platillo-no-encontrado': 'Mole poblano', 'platillo-cargando': 'Mole poblano' }[p];
    const sim = crearServicioPlatilloSimulado({ ajustes: { [chiles]: { calorias: 420 } }, noExisten: p === 'platillo-no-encontrado' ? [idDe('Mole poblano')] : [] });
    if (p === 'platillo-cargando') sim.retener();
    const analitica = analiticaSimulada();
    createRoot(document.getElementById('app')!).render(
      <PlatilloVista id={idDe(nombre)} servicio={sim.servicio} analitica={analitica} onVolver={() => undefined} />,
    );
  } else if (p && p.startsWith('menu-')) {
    const menuSim = crearServicioMenuSimulado({
      error: p === 'menu-limite' ? errorSimulado(429, 'DEMASIADAS_PETICIONES', 'x', 12) : undefined,
    });
    if (p === 'menu-cargando') menuSim.retener();
    let filtros = { alergenos: [], etiquetas: [] };
    const almacen = { leer: () => filtros, guardar: (f) => { filtros = f; } };
    const analitica = analiticaSimulada();
    createRoot(document.getElementById('app')!).render(
      <Menu slug="la-ceiba" mesa={p === 'menu-copia' ? null : 7} aviso={{ 'menu-copia': 'copia', 'menu-sin-red': 'sin_conexion' }[p] ?? null} servicio={menuSim.servicio} analitica={analitica} almacen={almacen} onVolver={() => undefined} onAbrir={() => undefined} />,
    );
  } else {
  const opciones = {
    bienvenida: {},
    'mesa-invalida': { errores: { entrar: errorSimulado(404, 'MESA_NO_ENCONTRADA') } },
    'mesa-llena': { ocupados: 12 },
    'sesion-cerrada': { errores: { estado: errorSimulado(410, 'SESION_CERRADA') } },
    'sin-conexion': { errores: { entrar: errorSimulado(0, 'SIN_RED') } },
    'error-generico': { errores: { entrar: errorSimulado(500, 'ERROR_INTERNO') } },
    'sin-lugar': { errores: { estado: errorSimulado(401, 'SIN_CREDENCIAL') } },
  }[p] ?? {};
  const sim = crearServicioEntradaSimulado({ ...opciones, restaurante: { nombre: 'La Ceiba' } });
  if (p === 'cargando') sim.retener('entrar');
  if (p === 'bienvenida' || p === 'alias') { sim.sentarOtro(); sim.sentarOtro(); }
  createRoot(document.getElementById('app')!).render(<PantallaEntrada codigo={CODIGO_SEMILLA} servicio={sim.servicio} />);
  }
  `,
  );
  servidor = await createServer({ root: frontend, server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
  await servidor.listen();
  const origen = `http://127.0.0.1:${servidor.httpServer.address().port}`;
  navegador = await abrirNavegador();
  const ctx = await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const pagina = await ctx.newPage();
  pagina.on('console', (m) => m.type() === 'error' && console.error('consola:', m.text()));
  // Las fotos del menú simulado viven en un dominio inventado: se sirve una imagen de relleno para ver el diseño con foto.
  await pagina.route('https://fotos.carta.example/**', (ruta) => {
    const tono = [24, 38, 52, 205][Math.floor(Math.random() * 4)];
    ruta.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="180"><defs><radialGradient id="g" cx="50%" cy="45%" r="60%"><stop offset="0" stop-color="hsl(' + tono + ',60%,62%)"/><stop offset="1" stop-color="hsl(' + tono + ',55%,32%)"/></radialGradient></defs><rect width="240" height="180" fill="url(#g)"/><circle cx="120" cy="90" r="46" fill="hsl(' + tono + ',70%,85%)" opacity=".85"/></svg>',
    });
  });
  const ir = async (nombre, esperar) => {
    await pagina.goto(`${origen}/node_modules/.guiones/comensal/captura-comensal.html?p=${nombre}`);
    await esperar();
    await pagina.waitForTimeout(600);
  };
  const guardar = (que) => pagina.screenshot({ path: join(salida, `${que}.png`), fullPage: true });
  const titulo = (nombre) => () => pagina.getByRole('heading', { name: nombre }).waitFor();

  await ir('cargando', () => pagina.getByRole('status').waitFor());
  await guardar('cargando');
  await ir('bienvenida', titulo('Estás en la mesa 7'));
  await pagina.waitForTimeout(3300); // un sondeo: aparece «3 personas en la mesa»
  await guardar('bienvenida');
  await ir('alias', titulo('Estás en la mesa 7'));
  await pagina.getByRole('button', { name: /Cambiar mi nombre/ }).click();
  await pagina.getByRole('dialog').waitFor();
  await pagina.getByRole('textbox', { name: 'Tu nombre' }).fill('Luz 🍕');
  await pagina.waitForTimeout(500);
  await guardar('alias-edicion');
  await ir('mesa-invalida', titulo('No encontramos esta mesa'));
  await guardar('mesa-invalida');
  await ir('mesa-llena', titulo('Esta mesa ya está completa'));
  await guardar('mesa-llena');
  await ir('sesion-cerrada', titulo('La mesa se cerró'));
  await guardar('sesion-cerrada');
  await ir('sin-conexion', titulo('Sin conexión'));
  await guardar('sin-conexion');
  await ir('error-generico', titulo('Algo salió mal'));
  await guardar('error-generico');
  await ir('sin-lugar', titulo('No pudimos guardar tu lugar'));
  await guardar('sin-lugar');

  // ── Menú (T-2.5) ──────────────────────────────────────────────────────────────────────
  const menu = titulo('La Ceiba');
  await ir('menu-cargando', () => pagina.getByRole('status').waitFor());
  await guardar('menu-cargando');
  await ir('menu-limite', titulo('Vamos un poco rápido'));
  await guardar('menu-limite');
  await ir('menu-inicio', menu);
  await pagina.getByRole('region', { name: 'Top 3 del chef' }).waitFor();
  await pagina.screenshot({ path: join(salida, 'menu-inicio.png') }); // sólo lo que se ve al abrir
  await guardar('menu-lista');
  await pagina.getByRole('heading', { name: 'Pescado a la veracruzana' }).scrollIntoViewIfNeeded();
  await pagina.waitForTimeout(300);
  await pagina.screenshot({ path: join(salida, 'menu-agotado.png') });
  // T-2.7: la última copia guardada (sin haber entrado a la mesa) y el aviso general de «sin conexión»: uno a la vez.
  await ir('menu-copia', menu);
  await pagina.getByText(AVISO_COPIA).waitFor();
  await pagina.screenshot({ path: join(salida, 'menu-copia-sin-conexion.png') });
  await ir('menu-sin-red', menu);
  await pagina.getByText(/^Sin conexión\./).waitFor();
  await pagina.screenshot({ path: join(salida, 'menu-banner-sin-conexion.png') });
  await ir('menu-busqueda', menu);
  await pagina.getByRole('searchbox', { name: 'Buscar en el menú' }).fill('PINA');
  await pagina.waitForTimeout(400);
  await guardar('menu-busqueda');
  await pagina.getByRole('searchbox', { name: 'Buscar en el menú' }).fill('sushi');
  await pagina.waitForTimeout(400);
  await guardar('menu-sin-resultados');
  await ir('menu-filtros', menu);
  await pagina.getByRole('button', { name: 'Filtros' }).click();
  await pagina.getByRole('dialog').waitFor();
  await pagina.getByRole('button', { name: 'Lácteos' }).click();
  await pagina.getByRole('button', { name: 'Gluten', exact: true }).click();
  await pagina.getByRole('button', { name: 'Vegetariano' }).click();
  await pagina.waitForTimeout(500);
  await pagina.screenshot({ path: join(salida, 'menu-filtros.png') });
  await pagina.getByRole('button', { name: /^Ver \d+ platillos?$/ }).click();
  await pagina.waitForTimeout(500);
  await guardar('menu-filtrado');

  // ── Comprobaciones de tamaño y de visibilidad (jsdom no mide) ───────────────────────────
  const fallos = [];
  const medir = async (etiqueta) => {
    const chicos = await pagina.evaluate(() =>
      [...document.querySelectorAll('button, [role="button"], input, a[href]')]
        .map((el) => ({ el, r: el.getBoundingClientRect(), css: getComputedStyle(el) }))
        .filter(({ r, css }) => r.width > 0 && r.height > 0 && css.visibility !== 'hidden')
        .filter(({ r }) => r.height < 43.5)
        .map(({ el, r }) => `${(el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 40)} (${Math.round(r.height)} px)`),
    );
    for (const c of chicos) fallos.push(`${etiqueta}: control de menos de 44 px de alto: ${c}`);
  };
  const sinDesbordeAncho = async (etiqueta) => {
    const [ancho, visible] = await pagina.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    if (ancho > visible + 1) fallos.push(`${etiqueta}: la página se desborda a lo ancho (${ancho} > ${visible})`);
  };
  const botonAplicarVisible = async (etiqueta) => {
    const caja = await pagina.getByRole('button', { name: /^Ver \d+ platillos?$/ }).boundingBox();
    const ventana = pagina.viewportSize();
    if (!caja || caja.y < 0 || caja.y + caja.height > ventana.height) {
      fallos.push(`${etiqueta}: «Ver N platillos» queda fuera de la ventana (${JSON.stringify(caja)} en ${ventana.width}×${ventana.height})`);
    }
  };
  await ir('menu-inicio', menu);
  await medir('menu 390×844');
  for (const [modo, texto, etiqueta] of [
    ['menu-copia', AVISO_COPIA, 'menu con aviso de copia'],
    ['menu-sin-red', /^Sin conexión\./, 'menu con banner sin conexión'],
  ]) {
    await ir(modo, menu);
    await pagina.getByText(texto).waitFor();
    await medir(etiqueta);
    const avisos = await pagina.locator('p[role="status"]').filter({ hasText: /conexión|copia/ }).count();
    if (avisos !== 1) fallos.push(`${etiqueta}: debe haber un solo aviso de conexión y hay ${avisos}`);
    await sinDesbordeAncho(etiqueta);
  }
  const configuraciones = [
    { nombre: 'menu-filtros-390', ancho: 390, alto: 844 },
    { nombre: 'menu-filtros-horizontal', ancho: 844, alto: 390 },
    { nombre: 'menu-filtros-bajo', ancho: 375, alto: 568 },
    { nombre: 'menu-filtros-zoom200', ancho: 390, alto: 844, zoom: true },
  ];
  for (const c of configuraciones) {
    await pagina.setViewportSize({ width: c.ancho, height: c.alto });
    await ir('menu-filtros', menu);
    if (c.zoom) await pagina.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    await pagina.getByRole('button', { name: 'Filtros' }).click();
    await pagina.getByRole('dialog').waitFor();
    await pagina.waitForTimeout(600);
    await medir(c.nombre);
    await botonAplicarVisible(c.nombre);
    await pagina.screenshot({ path: join(salida, `${c.nombre}.png`) });
  }

  // ── Detalle del platillo (T-2.6) ───────────────────────────────────────────────────────
  const sinDesborde = async (etiqueta) => {
    const [ancho, visible] = await pagina.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    if (ancho > visible + 1) fallos.push(`${etiqueta}: la página se desborda a lo ancho (${ancho} > ${visible})`);
    const cortados = await pagina.evaluate(() =>
      [...document.querySelectorAll('button')].filter((b) => [...b.querySelectorAll('span'), b].some((n) => n.clientWidth > 1 && n.scrollWidth > n.clientWidth + 1)).map((b) => (b.textContent || '').trim().slice(0, 40)),
    );
    for (const c of cortados) fallos.push(`${etiqueta}: el texto del botón se corta: ${c}`);
  };
  await pagina.setViewportSize({ width: 390, height: 844 });
  const detalles = [
    ['platillo-foto', 'Chiles rellenos de queso', 'detalle-foto'],
    ['platillo-ilustracion', 'Churros con chocolate', 'detalle-ilustracion'],
    ['platillo-agotado', 'Pescado a la veracruzana', 'detalle-agotado'],
    ['platillo-no-encontrado', 'Este platillo ya no está en el menú', 'detalle-no-encontrado'],
  ];
  for (const [modo, encabezado, archivo] of detalles) {
    await ir(modo, titulo(encabezado));
    await guardar(archivo);
    await medir(archivo);
    await sinDesborde(archivo);
  }
  await ir('platillo-cargando', () => pagina.getByRole('status').waitFor());
  await guardar('detalle-cargando');
  await medir('detalle-cargando');
  // Apaisado (844×390) y con el texto al 200 %: utilizables, sin desbordes y con el botón de volver a la vista.
  await pagina.setViewportSize({ width: 844, height: 390 });
  await ir('platillo-foto', titulo('Chiles rellenos de queso'));
  await pagina.screenshot({ path: join(salida, 'detalle-horizontal.png') });
  await medir('detalle-horizontal');
  await sinDesborde('detalle-horizontal');
  const volver = await pagina.getByRole('button', { name: 'Volver al menú' }).boundingBox();
  if (!volver || volver.y < 0 || volver.y + volver.height > 390) fallos.push('detalle-horizontal: «Volver al menú» queda fuera de la ventana');
  await pagina.setViewportSize({ width: 390, height: 844 });
  await ir('platillo-foto', titulo('Chiles rellenos de queso'));
  await pagina.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await pagina.waitForTimeout(500);
  await guardar('detalle-zoom200');
  await medir('detalle-zoom200');
  await sinDesborde('detalle-zoom200');

  // ── Mi mesa (T-3.5, T-4.147): el pie del detalle queda a la vista y la página cabe en 320×568, 375×568 y apaisado ──
  for (const [ancho, alto] of [[390, 844], [375, 568], [320, 568], [844, 390]]) {
    await pagina.setViewportSize({ width: ancho, height: alto });
    const etiqueta = `${ancho}×${alto}`;
    await ir('orden-detalle', () => pagina.getByRole('button', { name: /^Agregar · / }).waitFor());
    await guardar(`orden-detalle-${ancho}x${alto}`);
    const caja = await pagina.getByRole('button', { name: /^Agregar · / }).boundingBox();
    // El botón debe estar entero dentro de la ventana SIN desplazar: es el pie fijo (decisión del 12 de noviembre).
    if (!caja || caja.y < 0 || caja.y + caja.height > alto + 0.5) fallos.push(`orden-detalle ${etiqueta}: «Agregar» queda fuera de la ventana (${JSON.stringify(caja)})`);
    await medir(`orden-detalle ${etiqueta}`);
    await sinDesborde(`orden-detalle ${etiqueta}`);
    await ir('orden-hoja-12', () => pagina.getByRole('button', { name: BARRA }).waitFor());
    await abrirMiMesa(pagina);
    // Con una ronda enviada y nada sin enviar ya no sale «N de M listos» (AC-11.6): la mesa se ve por sus avatares.
    await pagina.getByRole('group', { name: 'Comensales en la mesa' }).getByRole('button').nth(11).waitFor();
    await pagina.waitForTimeout(500);
    await guardar(`orden-hoja-${ancho}x${alto}`);
    await medir(`orden-hoja ${etiqueta}`);
    await sinDesborde(`orden-hoja ${etiqueta}`);
  }
  await pagina.setViewportSize({ width: 390, height: 844 });

  // ── Cuenta, propina y «ya estás en la mesa» (T-3.15): teléfono y tablet ───────────────────
  /** «Mi mesa» o «Mi cuenta», la que esté encima del menú. */
  const encima = pagina.locator('main[data-pagina]');
  const abrirCuentaDesdeMiMesa = async () => {
    await abrirMiMesa(pagina);
    await abrirMiCuenta(pagina);
  };
  const t315 = {
    'cuenta-checkout': async () => {
      await abrirCuentaDesdeMiMesa();
    },
    'cuenta-pendientes': async () => {
      await abrirCuentaDesdeMiMesa();
      await encima.getByRole('button', { name: 'Cerrar mi cuenta' }).click();
      await pagina.getByText(/platillos sin confirmar en tu orden/).waitFor();
    },
    'cuenta-cerrada': async () => {
      await pagina.getByRole('button', { name: /^Mi cuenta/ }).click();
      await pagina.getByRole('region', { name: 'Para enseñar al mesero' }).waitFor();
      await pagina.waitForTimeout(400);
    },
    'cuenta-pagada': async () => {
      await pagina.getByRole('button', { name: /^Mi cuenta/ }).click();
      await pagina.getByText(/Marisol validó tu pago/).waitFor();
      await pagina.waitForTimeout(400);
    },
    ajustes: async () => {
      await abrirMiMesa(pagina);
      await encima.getByRole('button', { name: 'Mis ajustes' }).click(); // el menú de debajo tiene el suyo al pie
      await pagina.getByRole('dialog', { name: 'Mis ajustes' }).waitFor();
      await pagina.waitForTimeout(500);
    },
    'cierre-antes': async () => {
      await pagina.getByRole('button', { name: BARRA }).waitFor();
      await pagina.evaluate(() => window.__armaUnPlatillo());
      await pagina.getByRole('button', { name: /^1 platillo ·/ }).waitFor();
      await abrirMiMesa(pagina);
      await pagina.waitForTimeout(400);
    },
    'cierre-solo': async () => {
      await pagina.getByRole('button', { name: BARRA }).waitFor();
      await pagina.evaluate(() => window.__armaUnPlatillo());
      await pagina.getByRole('button', { name: /^1 platillo ·/ }).waitFor();
      await abrirMiMesa(pagina);
      await pagina.evaluate(() => window.__cierraElPersonal());
      await pagina.getByRole('heading', { name: 'Marisol cerró tu cuenta.' }).waitFor();
      await pagina.getByText('Lo que no habías confirmado no se pidió.').waitFor();
      await campana(encima).waitFor();
      await pagina.waitForTimeout(600);
    },
    'mi-orden-no-voy': async () => {
      await abrirMiMesa(pagina);
      await pagina.getByRole('button', { name: 'No voy a pedir' }).first().click();
      await pagina.getByText(/Listo: no vas a pedir/).waitFor();
    },
    'rechazo-otra-mesa': titulo('Ya estás en la mesa 7 de La Ceiba'),
    'rechazo-otra-mesa-solo-seguir': titulo('Ya estás en la mesa 7 de La Ceiba'),
    'rechazo-otra-mesa-con-deuda': titulo('Ya estás en la mesa 7 de La Ceiba'),
    'rechazo-cerrando': titulo('Esta mesa está cerrando su cuenta'),
    'fuera-de-la-mesa': titulo('Ya no estás en la mesa'),
  };
  for (const [ancho, alto] of [[375, 667], [820, 1180]]) {
    await pagina.setViewportSize({ width: ancho, height: alto });
    for (const [modo, preparar] of Object.entries(t315)) {
      const etiqueta = modo + ' ' + ancho + '×' + alto;
      await pagina.goto(origen + '/node_modules/.guiones/comensal/captura-comensal.html?p=t315-' + modo);
      await preparar();
      await pagina.waitForTimeout(500);
      // Las del cierre, del tamaño de la pantalla: es lo que la persona ve de golpe.
      if (modo.startsWith('cierre-')) await pagina.screenshot({ path: join(salida, modo + '-' + ancho + 'x' + alto + '.png') });
      else await guardar(modo + '-' + ancho + 'x' + alto);
      await medir(etiqueta);
      await sinDesbordeAncho(etiqueta);
    }
  }
  await pagina.setViewportSize({ width: 390, height: 844 });

  // ── T-4.24: la llave de la mesa ─────────────────────────────────────────────────────────
  const unirmeConCifras = async (cifras) => {
    await pagina.getByRole('button', { name: 'Unirme a la mesa 7' }).click();
    await pagina.getByRole('dialog', { name: 'Unirme a la mesa 7' }).waitFor();
    await pagina.getByLabel('Las seis cifras de la entrada').fill(cifras);
  };
  const unirmeSinLugar = async (codigo, dice) => {
    await pagina.evaluate((c) => window.__rechazarUnion(c), codigo);
    await unirmeConCifras('482913');
    await pagina.getByRole('button', { name: 'Entrar a la mesa' }).click();
    await pagina.getByText(dice).waitFor();
  };
  const dentroDeLaMesa = async () => {
    await unirmeConCifras('482913');
    await pagina.getByRole('button', { name: 'Entrar a la mesa' }).click();
    await pagina.getByRole('button', { name: BARRA }).waitFor();
  };
  const t424 = {
    viendo: async () => {
      await pagina.getByRole('button', { name: 'Unirme a la mesa 7' }).waitFor();
      await pagina.getByRole('button', { name: /^2 platillos ·/ }).waitFor();
    },
    'viendo-cerrado': async () => {
      await pagina.getByText(/Ahora estamos cerrados/).waitFor();
    },
    unirme: async () => {
      await unirmeConCifras('482');
      await pagina.waitForTimeout(400);
    },
    'unirme-error': async () => {
      await unirmeConCifras('000000');
      await pagina.getByRole('button', { name: 'Entrar a la mesa' }).click();
      await pagina.getByText('Ese código no es.').waitFor();
    },
    'unirme-llena': async () => {
      await unirmeSinLugar('SESION_LLENA', /Esta mesa ya está completa/);
    },
    'unirme-cerrando': async () => {
      await unirmeSinLugar('MESA_CERRANDO_CUENTA', /Esta mesa está cerrando su cuenta/);
    },
    agregar: async () => {
      await dentroDeLaMesa();
      await abrirMiMesa(pagina);
      await pagina.getByRole('button', { name: 'Agregar a alguien' }).click();
      await pagina.getByRole('img', { name: 'Código QR de la llave' }).waitFor();
      await pagina.waitForTimeout(400);
    },
    avisos: async () => {
      await dentroDeLaMesa();
      await pagina.evaluate(() => {
        const otro = window.__sim.sentarOtro();
        const intruso = window.__sim.sentarOtro();
        window.__sim.fijarDudas([{ sobre_miembro_id: intruso.id, por_miembro_id: otro.id, creada_en: new Date().toISOString() }]);
      });
      await pagina.getByText(/no conoce a Comensal 3/).waitFor({ timeout: 9000 });
    },
    'pantalla-llave': async () => {
      await pagina.getByRole('button', { name: 'Unirme a la mesa' }).waitFor();
    },
    'sin-pase': async () => {
      await pagina.getByRole('heading', { name: 'Tu lugar en la mesa venció' }).waitFor();
    },
  };
  for (const [ancho, alto] of [[375, 667], [820, 1180]]) {
    await pagina.setViewportSize({ width: ancho, height: alto });
    for (const [modo, preparar] of Object.entries(t424)) {
      const etiqueta = 'llave-' + modo + ' ' + ancho + '×' + alto;
      await pagina.goto(origen + '/node_modules/.guiones/comensal/captura-comensal.html?p=t424-' + modo + (modo === 'pantalla-llave' ? '#secreto-de-prueba-aaaaaaaa' : ''));
      await preparar();
      await pagina.waitForTimeout(500);
      await guardar('llave-' + modo + '-' + ancho + 'x' + alto);
      await medir(etiqueta);
      await sinDesbordeAncho(etiqueta);
    }
  }
  const t445 = {
    llena: 'Sigues en la mesa 7',
    cerrando: 'Sigues en la mesa 7',
    codigo: 'Sigues en la mesa 7',
    vencida: 'Sigues en la mesa 7',
    llave: 'Sigues en la mesa 7',
    'con-deuda': 'Ya estás en la mesa 7 de La Ceiba',
    limite: 'Ya estás en la mesa 7 de La Ceiba',
    'sin-confirmar': 'Estamos confirmando tu cambio de mesa',
    'sin-saber': 'No pudimos confirmar tu cambio de mesa',
    'llave-sin-saber': 'No pudimos confirmar tu cambio de mesa',
    'sin-mesa': null, // ya no tenía otra: vuelve al menú de la 8, con la hoja «Unirme» abierta
  };
  for (const [ancho, alto] of [[375, 667], [820, 1180]]) {
    await pagina.setViewportSize({ width: ancho, height: alto });
    for (const [modo, tituloFinal] of Object.entries(t445)) {
      const etiqueta = 'cambio-' + modo + ' ' + ancho + '×' + alto;
      await pagina.goto(origen + '/node_modules/.guiones/comensal/captura-comensal.html?p=t445-' + modo + (modo.startsWith('llave') ? '#secreto-de-prueba-aaaaaaaa' : ''));
      if (modo.startsWith('llave')) await pagina.getByRole('button', { name: 'Unirme a la mesa' }).click();
      else {
        await pagina.getByRole('button', { name: 'Unirme a la mesa 8' }).click();
        await pagina.getByLabel('Las seis cifras de la entrada').fill('482913');
        await pagina.getByRole('button', { name: 'Entrar a la mesa' }).click();
      }
      await pagina.getByRole('heading', { name: 'Ya estás en la mesa 7 de La Ceiba' }).waitFor();
      await pagina.evaluate(() => window.__antesDelCambio());
      await pagina.getByRole('button', { name: 'Cambiarme a esta mesa' }).click();
      if (modo === 'con-deuda' || modo === 'limite') await pagina.getByRole('alert').waitFor();
      if (modo.endsWith('sin-saber')) {
        await pagina.getByRole('heading', { name: 'Estamos confirmando tu cambio de mesa' }).waitFor({ timeout: 9000 });
        await pagina.evaluate(() => {
          const deVerdad = Date.now.bind(Date);
          Date.now = () => deVerdad() + 180_000; // pasaron los tres minutos
          document.dispatchEvent(new Event('visibilitychange'));
        });
      }
      if (tituloFinal) await pagina.getByRole('heading', { name: tituloFinal }).waitFor({ timeout: 9000 });
      else await pagina.getByRole('dialog').getByText('Ese código no es').waitFor({ timeout: 9000 });
      if (modo === 'llave-sin-saber') {
        await pagina.getByRole('button', { name: 'Ver mi mesa' }).click();
        await pagina.getByRole('alert').waitFor();
      }
      await pagina.waitForTimeout(500);
      await guardar('cambio-' + modo + '-' + ancho + 'x' + alto);
      await medir(etiqueta);
      await sinDesbordeAncho(etiqueta);
    }
  }
  // ── «Yo pago la de Ana» (T-4.53): también a 320 px, con nombres largos y dos cuentas ────────
  const LARGOS = [
    ['Guadalupe del Carmen R.', [{ nombre: 'Enchiladas suizas con pollo deshebrado y crema', cantidad: 2, importeCentavos: 29000 }, { nombre: 'Agua de jamaica', cantidad: 3, importeCentavos: 13500 }]],
    ['Maximilianoooooooooooooo', [{ nombre: 'Flan', cantidad: 1, importeCentavos: 6000 }]],
  ];
  const dejar = async (cuales) => {
    for (const [alias, platillos] of cuales) await pagina.evaluate(([a, p]) => window.__dejar(a, p), [alias, platillos]);
  };
  const ANA = [['Ana', [{ nombre: 'Cerveza', cantidad: 2, importeCentavos: 13000 }]]];
  const abrirBloqueada = async () => {
    await abrirCuentaDesdeMiMesa();
    await pagina.getByRole('region', { name: 'Cuentas que quedaron en la mesa' }).waitFor();
  };
  const confirmar = async () => {
    await dejar(ANA);
    await abrirBloqueada();
    await pagina.getByRole('button', { name: 'Yo pago la de Ana' }).click();
    await pagina.getByRole('heading', { name: '¿Pagas tú la cuenta de Ana?' }).waitFor();
    await pagina.waitForTimeout(700); // pasada la pausa de lo recién pintado
  };
  const tocarPagar = () => pagina.getByRole('button', { name: /^Yo pago la de Ana \(/ }).click();
  /** La petición ni sale: si el servidor la hubiera aplicado, mi cuenta lo diría y no habría duda que enseñar. */
  const sinRespuesta = async (veces = 40) => {
    await pagina.evaluate((n) => {
      for (let i = 0; i < n; i += 1) window.__cuenta.fallarUnaVez('tomarCuenta', new window.__ErrorApi(0, 'SIN_RED', 'Sin red.', {}, 'r', null));
    }, veces);
    await tocarPagar();
    await pagina.getByText(/^No nos llegó la respuesta/).waitFor();
    await pagina.waitForTimeout(ESPERA_DE_LA_PAGINA_MS); // la página acaba de cambiar sola
  };
  /** Se deja de pagar sin saber y la petición de antes llega después: el servidor la aplica. */
  const yLaDeAntesLlega = async () => {
    const ana = await pagina.evaluate(() => window.__cuenta.enLaMesa()[0].miembro_id);
    await sinRespuesta(1);
    await pagina.getByRole('button', { name: 'Ya no quiero pagarla' }).click();
    await pagina.getByText(/^Dejamos de intentarlo/).waitFor();
    await pagina.evaluate(async (id) => {
      await window.__cuenta.servicio.tomarCuenta(id, 13000);
    }, ana);
  };
  const t453 = {
    'mesa-en-mi-orden': async () => {
      await dejar(LARGOS);
      await abrirMiMesa(pagina);
      await pagina.getByRole('region', { name: 'Cuentas que quedaron en la mesa' }).waitFor();
    },
    'mesa-al-cerrar': async () => {
      await dejar(LARGOS);
      await abrirBloqueada();
    },
    'mesa-confirmar-largo': async () => {
      await dejar(LARGOS);
      await abrirBloqueada();
      await pagina.getByRole('button', { name: /^Yo pago la de Guadalupe/ }).click();
      await pagina.getByRole('heading', { name: /^¿Pagas tú la cuenta de Guadalupe/ }).waitFor();
    },
    'mesa-mismo-nombre': async () => {
      await dejar([...ANA, ['Ana', [{ nombre: 'Flan', cantidad: 1, importeCentavos: 6000 }]]]);
      await abrirBloqueada();
      await pagina.getByRole('button', { name: 'Yo pago la de Ana ●2' }).waitFor();
    },
    'mesa-confirmar': confirmar,
    'mesa-total-cambiado': async () => {
      await confirmar();
      await pagina.evaluate(() => {
        const c = window.__cuenta.enLaMesa()[0];
        window.__cuenta.cambiarLaDejada(c.miembro_id, [{ nombre: 'Cerveza', cantidad: 3, importeCentavos: 19500 }]);
      });
      await pagina.getByText(/El total cambió: ahora son \$195\.00/).waitFor();
    },
    'mesa-sin-respuesta': async () => {
      await confirmar();
      await sinRespuesta();
    },
    'mesa-sin-respuesta-tarjeta': async () => {
      await confirmar();
      await sinRespuesta();
      await pagina.getByRole('button', { name: 'Volver', exact: true }).click();
      await pagina.getByRole('region', { name: 'Cuentas que quedaron en la mesa' }).waitFor();
    },
    'mesa-dejada-de-pagar': async () => {
      await confirmar();
      await sinRespuesta();
      await pagina.getByRole('button', { name: 'Ya no quiero pagarla' }).click();
      await pagina.getByText(/^Dejamos de intentarlo/).waitFor();
    },
    'mesa-si-paso': async () => {
      await confirmar();
      await yLaDeAntesLlega();
      await pagina.getByText(/sí pasó a la tuya/).waitFor();
    },
    'mesa-si-paso-menu': async () => {
      await confirmar();
      await yLaDeAntesLlega();
      await volverAlMenu(pagina);
      await pagina.getByRole('button', { name: 'Entendido' }).waitFor();
    },
    'mesa-pagada': async () => {
      await confirmar();
      await tocarPagar();
      await pagina.getByText(/^Listo: la cuenta de Ana/).waitFor();
    },
    'mesa-ya-la-paga': async () => {
      await confirmar();
      await pagina.evaluate(() => {
        window.__cuenta.fallarUnaVez('tomarCuenta', new window.__ErrorApi(409, 'CUENTA_YA_TOMADA', 'Beto ya paga esa cuenta.', { la_paga: { miembro_id: 'otro', alias: 'Beto' } }, 'r', null));
      });
      await tocarPagar();
      await pagina.getByText('Beto ya paga la de Ana.').waitFor();
    },
    'mesa-ya-cerre': async () => {
      await pagina.evaluate(() => window.__cierraElPersonal());
      await pagina.getByRole('heading', { name: 'Marisol cerró tu cuenta.' }).waitFor();
      await dejar(ANA);
      await pagina.getByRole('region', { name: 'Cuentas que quedaron en la mesa' }).waitFor();
    },
    'mesa-ya-pague': async () => {
      await pagina.evaluate(() => {
        window.__cierraElPersonal();
        window.__cuenta.validarPago('Marisol');
      });
      await dejar(ANA);
      await pagina.getByRole('button', { name: /^Mi cuenta/ }).click().catch(() => undefined);
      await pagina.getByText(/Tu pago ya se validó: la puede pagar otra persona/).waitFor();
    },
  };
  /** Nada de la hoja o de la página de encima se sale por los lados (desplazan por dentro: el documento no lo delata). */
  const sinDesbordeEncima = async (etiqueta) => {
    const fuera = await pagina.evaluate(() => {
      const hoja = document.querySelector('[role="dialog"]') ?? document.querySelector('main[data-pagina]');
      if (!hoja) return ['no hay nada abierto encima del menú'];
      const borde = hoja.getBoundingClientRect();
      // El encabezado de `HojaInferior` mete su «×» con margen negativo en todas las hojas: no es de esta tarea.
      return [...hoja.querySelectorAll('*')]
        .filter((el) => el.tagName !== 'HEADER' && !el.closest('[aria-label="Comensales en la mesa"]')) // la fila de personas se desliza de lado
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && (r.right > borde.right + 1 || r.left < borde.left - 1 || (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1));
        })
        .slice(0, 3)
        .map((el) => `${el.tagName} «${(el.textContent || '').trim().slice(0, 40)}»`);
    });
    for (const f of fuera) fallos.push(`${etiqueta}: se sale a lo ancho: ${f}`);
  };
  for (const [ancho, alto] of [[320, 568], [375, 667], [820, 1180]]) {
    await pagina.setViewportSize({ width: ancho, height: alto });
    for (const [modo, preparar] of Object.entries(t453)) {
      const etiqueta = modo + ' ' + ancho + '×' + alto;
      await pagina.goto(origen + '/node_modules/.guiones/comensal/captura-comensal.html?p=t453-' + modo);
      await pagina.getByRole('button', { name: BARRA }).or(pagina.getByRole('button', { name: /^Mi cuenta/ })).first().waitFor();
      await preparar();
      await pagina.waitForTimeout(600);
      // Lo que se ve en el teléfono y, si se desliza, lo que queda debajo.
      await pagina.screenshot({ path: join(salida, `${modo}-${ancho}x${alto}.png`) });
      const desplazo = await pagina.evaluate(() => {
        let desplazo = false;
        for (const el of document.querySelectorAll('[role="dialog"], [role="dialog"] *, main[data-pagina] *')) {
          if (el.scrollHeight > el.clientHeight + 8 && /auto|scroll/.test(getComputedStyle(el).overflowY)) {
            el.scrollTop = el.scrollHeight;
            desplazo = true;
          }
        }
        return desplazo;
      });
      if (desplazo) await pagina.screenshot({ path: join(salida, `${modo}-${ancho}x${alto}-abajo.png`) });
      await medir(etiqueta);
      await sinDesbordeAncho(etiqueta);
      if (!modo.endsWith('-menu')) await sinDesbordeEncima(etiqueta); // en ésas el aviso está sobre el menú
    }
  }
  await pagina.setViewportSize({ width: 390, height: 844 });

  // ── T-4.91: lo que hay que preguntar, con filtros puestos (AC-47.3 y AC-47.27) ──
  const ponerLetra = (letra) => pagina.evaluate((pct) => document.documentElement.style.setProperty('font-size', pct + '%', 'important'), letra);
  const pregunta = async (modo, que, ancho, alto, letra, antes = async () => {}) => {
    const etiqueta = `pregunta-${que}-${ancho}-${letra}`;
    await pagina.setViewportSize({ width: ancho, height: alto });
    await pagina.goto(`${origen}/node_modules/.guiones/comensal/captura-comensal.html?p=t491-${modo}`);
    await pagina.getByText(/^Dice "/).first().waitFor();
    await ponerLetra(letra);
    await antes();
    await pagina.waitForTimeout(400);
    await pagina.screenshot({ path: join(salida, `${etiqueta}.png`) });
    await medir(etiqueta);
    await sinDesbordeAncho(etiqueta);
  };
  for (const ancho of [320, 390]) {
    for (const letra of [100, 200]) {
      await pregunta('menu', 'menu', ancho, 844, letra, () => pagina.getByText(/^Dice "/).first().evaluate((el) => el.closest('[data-platillo]').scrollIntoView({ block: 'start' })));
      await pregunta('menu', 'filtros', ancho, 844, letra, async () => {
        await pagina.getByRole('button', { name: /^Filtros/ }).click();
        await pagina.getByRole('heading', { name: 'Alérgenos que evitas' }).waitFor();
      });
      for (const modo of ['una', 'cinco', 'agotado']) await pregunta(modo, `platillo-${modo}`, ancho, 844, letra);
    }
  }
  // Con el teléfono bajo o de lado, y con el aviso de que no se pudo agregar, que va en la misma caja.
  for (const [ancho, alto, letra] of [[320, 568, 200], [375, 667, 200], [844, 390, 100], [844, 390, 200]]) {
    await pregunta('cinco', `platillo-cinco-x${alto}`, ancho, alto, letra);
    await pregunta('fallo', `platillo-fallo-x${alto}`, ancho, alto, letra, async () => {
      await pagina.getByRole('button', { name: /^Agregar · / }).click();
      await pagina.getByRole('alert').waitFor();
    });
  }
  await pregunta('fallo', 'platillo-fallo-x844', 390, 844, 100, () => pagina.getByRole('button', { name: /^Agregar · / }).click());
  await pagina.setViewportSize({ width: 390, height: 844 });

  // ── T-4.65: quién lee la nota (AC-10.5), en la mesa y antes de unirse, con uno y con varios platillos ──
  const QUIEN_LEE = 'La leen tu mesa y el personal.';
  for (const [ancho, alto] of [[320, 568], [375, 667]]) {
    await pagina.setViewportSize({ width: ancho, height: alto });
    for (const [donde, modo] of [['en-la-mesa', 'orden-hoja'], ['antes-de-unirse', 't424-viendo']]) {
      for (const cuantos of ['varios', 'uno']) {
        const etiqueta = `nota-${donde}-${cuantos}-${ancho}x${alto}`;
        await pagina.goto(origen + '/node_modules/.guiones/comensal/captura-comensal.html?p=' + modo);
        await abrirMiMesa(pagina);
        // Un campo abierto a la vez: cada platillo se abre y se mide el suyo.
        const abridores = pagina.getByRole('button', { name: /^Cantidad y nota de / });
        const campos = pagina.getByRole('textbox', { name: 'Nota para la cocina' });
        await abridores.nth(1).waitFor();
        if (cuantos === 'uno') {
          await abridores.last().click();
          await pagina.getByRole('button', { name: 'Quitar', exact: true }).click();
          await abridores.nth(1).waitFor({ state: 'detached' });
        }
        const medidas = [];
        for (let i = 0; i < (await abridores.count()); i += 1) {
          await abridores.nth(i).click();
          medidas.push(
            await campos.evaluate((el) => {
              const frase = document.getElementById(el.getAttribute('aria-describedby') ?? '');
              const c = el.getBoundingClientRect();
              const f = frase?.getBoundingClientRect();
              return {
                dice: frase?.textContent ?? null,
                id: frase?.id ?? null,
                alto: c.height,
                debajo: f ? f.top >= c.bottom : false,
                cortada: frase ? frase.scrollWidth > frase.clientWidth + 1 : true,
                renglones: f ? Math.round(f.height / parseFloat(getComputedStyle(frase).lineHeight)) : 0,
              };
            }),
          );
        }
        if (new Set(medidas.map((m) => m.id)).size !== medidas.length) fallos.push(`${etiqueta}: dos campos comparten la frase`);
        for (const m of medidas) {
          if (m.dice !== QUIEN_LEE) fallos.push(`${etiqueta}: un campo se describe con «${m.dice}»`);
          if (m.alto < 43.5) fallos.push(`${etiqueta}: el campo mide ${m.alto} px de alto`);
          if (!m.debajo || m.cortada || m.renglones !== 1) fallos.push(`${etiqueta}: la frase se encima, se corta o se parte (${JSON.stringify(m)})`);
        }
        await campos.last().evaluate((el) => el.scrollIntoView({ block: 'center' }));
        await pagina.waitForTimeout(300);
        await pagina.screenshot({ path: join(salida, `${etiqueta}.png`) });
        await medir(etiqueta);
        await sinDesbordeAncho(etiqueta);
        await sinDesbordeEncima(etiqueta);
      }
    }
  }
  await pagina.setViewportSize({ width: 390, height: 844 });

  if (fallos.length > 0) {
    console.error('Comprobaciones fallidas:\n - ' + fallos.join('\n - '));
    process.exitCode = 1;
  } else {
    console.log('Comprobaciones de tamaño táctil y de botón visible: ok');
  }
  console.log(`Capturas en ${salida}`);
} finally {
  await navegador?.close();
  await servidor?.close();
  limpiar();
}
