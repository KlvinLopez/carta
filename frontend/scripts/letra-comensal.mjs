/**
 * Las pantallas del comensal que mide `verificar-letra.mjs` (T-4.92). Cada escenario deja puesta una pantalla u hoja contra
 * la API real y `verificar-letra` la mide. Usan su propio servidor (`servidor`), para que lo que hacen no cambie las
 * pantallas del panel mientras se miden, y cada uno su mesa: nunca la 1, que el panel usa.
 *
 * **Una pantalla u hoja nueva del comensal entra aquí.**
 */
import { abrirAgregar, abrirCampana, abrirCantidadYNota, abrirMiCuenta, abrirMiMesa, botonDeCerrar, campana, ComensalHttp, confirmarMiOrden, contestarAvisos, esperarA, llamarAlMesero, PersonalDeGuion, secreto, unirseEnPantalla, irALaMesa, SLUG, BARRA } from './comun.mjs';
import { conTextos } from './textos-publicados.mjs';

/** Con nombres que escribe alguien: uno largo de verdad y el peor caso (24 letras, la más ancha, sin espacios). */
const ALIAS_LARGO = 'Maximiliano Alejandro';
const ALIAS_PEOR = 'W'.repeat(24);
const RESTAURANTE_LARGO = 'Cocina de la Abuela Refugio y Compañía';
// Con una palabra que no cabe sola en un renglón: sin `overflow-wrap` en lo pedido, se sale de la hoja.
const PLATILLO_LARGO = 'Chile en nogada extraordinariamentepoblano de temporada con nuez de Castilla';

/** `textos`: lo que contesta `GET /p/textos` con los textos publicados (`leerTextosPublicados`), para la sección 14. */
export function escenariosDelComensal(servidor, textos) {
  const { origen, sql } = servidor;
  const rid = sql(`select id from restaurante where slug = '${SLUG}'`);
  const mesa = (numero) => {
    const una = servidor.mesas().find((m) => m.numero === numero);
    return { numero, codigo: secreto(una.codigo, 'codigo') };
  };
  const platilloId = (nombre) => sql(`select id from platillo where restaurante_id = '${rid}' and nombre = '${nombre}'`);

  const carta = (g, numero) => {
    const { codigo } = mesa(numero);
    const { pagina } = g;
    const ver = (platillo) => pagina.getByRole('button', { name: `Ver ${platillo}`, exact: true }).first();
    const menu = async () => {
      await pagina.goto(`${origen}/m/${codigo}/menu`);
      await ver('Guacamole de la casa').waitFor();
    };
    return { codigo, ver, menu };
  };
  /** Cualquier pantalla u hoja del comensal: se mide lo que se ve, bajando (`body`, lo tapado es `inert`). */
  const medir = (g) => (nombre, abrir) => g.pantalla(nombre, abrir, 'body', { comensal: true });
  const detalle = async (personal, numero) => (await personal.http.pedir('GET', `/mesas/${(await personal.mesa(numero)).id}`)).datos;
  const delPersonal = async (personal, ruta, cuerpo) => {
    const r = await personal.http.pedir('POST', ruta, cuerpo);
    if (r.estado >= 300) throw new Error(`El personal no pudo (${ruta}): ${r.estado} ${r.datos?.error?.codigo ?? ''}`);
    return r.datos;
  };

  // ── Quien sólo escaneó, y la entrada que falla ──────────────────────────────────────────────────────────────
  // Los teléfonos del personal se autorizan de uno en uno: el servidor no deja más de tres códigos pendientes por red.
  let turno = Promise.resolve();
  const entrarElPersonal = (aparato) => {
    const personal = turno.then(() => PersonalDeGuion.entrar(servidor, { aparato }));
    turno = personal.catch(() => {});
    return personal;
  };

  const visitante = async (g) => {
    const { pagina, boton, hoja } = g;
    const pantalla = medir(g);
    const { codigo, ver, menu } = carta(g, 2);
    const personal = await entrarElPersonal('Teléfono de la puerta');
    g.titulo('9. El comensal que sólo escaneó');
    await pantalla('el menú sin unirse', menu);
    await pantalla('un platillo sin unirse', async () => {
      await menu();
      await ver('Guacamole de la casa').click();
      await boton(/^Agregar · /).waitFor();
    });
    await pantalla('un platillo agotado', async () => {
      await pagina.goto(`${origen}/m/${codigo}/platillo/${platilloId('Pulpo a las brasas')}`);
      await pagina.getByText('Hoy no se puede pedir este platillo.').waitFor();
    });
    const filtros = async () => {
      await menu();
      await boton(/^Filtros/).click();
      await hoja.waitFor();
    };
    await pantalla('los filtros', filtros);
    /** El menú sin los filtros de la pantalla anterior, que quedan guardados en el teléfono: se quitan con el botón de la app. */
    const sinFiltros = async () => {
      await menu();
      // El menú lleva el foco a su título un momento después de pintarse. Si eso cae entre que `fill` enfoca el buscador y que
      // escribe, el texto se pierde sin ningún error: en WebKit, 34 de 2077 veces sin esta espera y ninguna de 2076 con ella (T-4.137).
      await pagina.locator('main h1:focus').waitFor();
      await boton(/^Filtros/).waitFor();
      if ((await boton(/^Filtros, \d+ activos$/).count()) > 0) {
        await boton(/^Filtros/).click();
        await hoja.getByRole('button', { name: 'Quitar filtros' }).click();
        await hoja.getByRole('button', { name: /^Ver \d+ platillos$/ }).click();
      }
      await boton(/^Filtros$/).waitFor();
    };
    const filtrado = async () => {
      await sinFiltros();
      await boton(/^Filtros/).click();
      await hoja.getByRole('button', { name: /Lácteos/ }).click();
      await hoja.getByRole('button', { name: /^Ver \d+ platillos$/ }).click();
      await pagina.getByText(/^Dice "/).first().waitFor();
    };
    await pantalla('el menú filtrado, con algo que preguntar', filtrado);
    await pantalla('un platillo que pide preguntar', async () => {
      await filtrado();
      await ver('Sopa de tortilla').click();
      await boton(/^Agregar · /).waitFor();
    });
    await pantalla('el menú sin resultados', async () => {
      await sinFiltros();
      await pagina.getByRole('searchbox', { name: 'Buscar en el menú' }).fill('zzzzzz');
      await pagina.getByText(/^No encontramos platillos con/).waitFor();
    });
    const unirme = async () => {
      await menu();
      await boton(/^Unirme a la mesa \d+$/).click();
      await hoja.getByLabel('Las seis cifras de la entrada').waitFor();
    };
    await pantalla('unirme, las seis cifras', unirme);
    await pantalla('unirme con un código que no es', async () => {
      await unirme();
      await hoja.getByLabel('Las seis cifras de la entrada').fill('000000');
      await hoja.getByRole('button', { name: 'Entrar a la mesa' }).click();
      await hoja.getByText('Ese código no es.').waitFor();
    });
    await pantalla('mi orden antes de unirse', async () => {
      await menu();
      await ver('Guacamole de la casa').click();
      await boton(/^Agregar · /).click();
      await pagina.getByText('Agregado a tu orden').waitFor();
      await boton('Volver al menú').click();
      const miOrden = await abrirMiMesa(pagina);
      await abrirCantidadYNota(miOrden);
      await miOrden.getByLabel('Nota para la cocina').fill('Sin cebolla y con el chile aparte, por favor');
      await miOrden.getByLabel('Nota para la cocina').blur();
    });

    const { rutaLlave } = await personal.darEntrada(4);
    await pantalla('la entrada de una llave', async () => {
      await pagina.goto(`${origen}${rutaLlave}`);
      await pagina.getByRole('heading', { name: 'Te dieron entrada a una mesa' }).waitFor();
    });
    await pantalla('una entrada que ya no vale', async () => {
      await pagina.goto(`${origen}/m/llave`);
      await pagina.getByRole('heading', { name: 'Esta entrada ya no vale' }).waitFor();
    });

    g.titulo('10. Cuando no se puede entrar');
    const detalles = { restaurante: { nombre: RESTAURANTE_LARGO, slug: SLUG }, mesa_numero: 12, puede_cambiarse: true, puede_llamar: true };
    /** La respuesta que da el servidor, puesta a mano: la pantalla es la que se mide. */
    const responder = (ruta, estado, codigo_, suyos = detalles) =>
      pagina.route(`**/api/v1/p/${ruta}`, (r) =>
        r.fulfill({ status: estado, contentType: 'application/json', body: JSON.stringify({ error: { codigo: codigo_, mensaje: 'x', detalles: suyos } }) }),
      );
    const fallo = (nombre, estado, codigo_, titulo) =>
      pantalla(nombre, async () => {
        await pagina.unrouteAll({ behavior: 'ignoreErrors' });
        if (estado === 0) await pagina.route('**/api/v1/p/**', (r) => r.abort());
        else await responder('**', estado, codigo_);
        await pagina.goto(`${origen}/m/${codigo}`);
        await pagina.getByRole('heading', { level: 1, name: titulo }).waitFor();
      });
    await pantalla('la mesa que no existe', async () => {
      await pagina.goto(`${origen}/m/${'A'.repeat(22)}`);
      await pagina.getByRole('heading', { level: 1, name: 'No encontramos esta mesa' }).waitFor();
    });
    await fallo('el menú que ya no está', 404, 'NO_ENCONTRADO', 'Este menú ya no está disponible');
    await fallo('la mesa que se cerró', 410, 'SESION_CERRADA', 'La mesa se cerró');
    await fallo('la mesa completa', 409, 'SESION_LLENA', 'Esta mesa ya está completa');
    await fallo('la mesa cerrando su cuenta', 409, 'MESA_CERRANDO_CUENTA', 'Esta mesa está cerrando su cuenta');
    await fallo('ya no estás en la mesa', 403, 'FUERA_DE_LA_MESA', 'Ya no estás en la mesa');
    await fallo('ya estás en otra mesa', 409, 'YA_EN_OTRA_MESA', /^Ya estás en la mesa 12/);
    await fallo('pide tu entrada', 409, 'LLAVE_NECESARIA', 'Pide tu entrada a la mesa');
    await fallo('sin conexión', 0, '', 'Sin conexión');
    await fallo('vamos un poco rápido', 429, 'DEMASIADAS_PETICIONES', 'Vamos un poco rápido');
    await fallo('algo salió mal', 500, 'ERROR_INTERNO', 'Algo salió mal');
    await fallo('no pudimos guardar tu lugar', 401, 'TOKEN_EXPIRADO', 'No pudimos guardar tu lugar');
  };

  // ── En la mesa ──────────────────────────────────────────────────────────────────────────────────────────────
  /** Une este teléfono a la mesa `numero`: escanea, mira el menú y escribe las cifras que da el personal. */
  const sentarse = async (g, personal, numero) => {
    const { codigo, menu } = carta(g, numero);
    await menu();
    const { cifras } = await personal.darEntrada(numero);
    await unirseEnPantalla(g.pagina, cifras);
    await g.boton(BARRA).waitFor();
    return codigo;
  };
  /** El personal atiende (y si se pide, sirve) las comandas de esa mesa. */
  const atenderComandas = async (personal, numero, servir = false) => {
    const { comandas } = (await personal.http.pedir('GET', '/comandas')).datos;
    for (const c of comandas.filter((c) => c.mesa_numero === numero)) {
      await delPersonal(personal, `/comandas/${c.id}/atender`);
      if (servir) await delPersonal(personal, `/comandas/${c.id}/servir`);
    }
  };
  /** Otro comensal en la mesa, con su nombre. */
  const acompanante = async (personal, numero, alias) => {
    const otro = await ComensalHttp.sentar(servidor, personal, mesa(numero));
    const r = await otro.http.pedir('PATCH', '/miembro', { alias });
    if (r.estado !== 200) throw new Error(`No pudo llamarse ${alias}: ${r.estado}`);
    return otro;
  };
  /**
   * Las tarjetas de «Entró…» se cierran: tapan el encabezado y ya se midieron. Salen al llegar el estado de la mesa, así
   * que se esperan los `cuantos` que tocan.
   */
  const sinAvisos = (g, cuantos) => contestarAvisos(g.pagina, { cuantos });

  const laMesa = async (g) => {
    const { pagina, boton, hoja } = g;
    const pantalla = medir(g);
    const personal = await entrarElPersonal('Teléfono de la mesa');
    const { codigo, ver, menu } = carta(g, 3);
    await sentarse(g, personal, 3);
    const largo = await acompanante(personal, 3, ALIAS_LARGO);
    const peor = await acompanante(personal, 3, ALIAS_PEOR);
    g.titulo('11. En la mesa');
    const limpio = async () => {
      await menu();
      await sinAvisos(g, 2);
    };
    await pantalla('los avisos de la mesa', async () => {
      await menu();
      await pagina.getByText(`Entró ${ALIAS_PEOR}`).waitFor();
    });
    // Los avisos van debajo de la salida de la pantalla, también cuando el encabezado se parte en dos renglones (T-4.156).
    await menu();
    await pagina.getByText(`Entró ${ALIAS_PEOR}`).waitFor();
    const suCampana = campana(pagina);
    const tapada = [];
    for (const width of [320, 375, 390]) {
      for (const letra of [100, 200]) {
        await pagina.setViewportSize({ width, height: 844 });
        await pagina.evaluate((v) => document.documentElement.style.setProperty('font-size', `${v}%`, 'important'), letra);
        await g.esperarUnRato();
        const quien = await suCampana.evaluate((salida) => {
          const r = salida.getBoundingClientRect();
          const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          const donde = `campana de ${Math.round(r.top)} a ${Math.round(r.bottom)}, avisos bajo ${document.documentElement.style.getPropertyValue('--bajo-la-salida') || 'nada'}`;
          return salida.contains(el) ? '' : `${el?.tagName} «${(el?.textContent ?? '').trim().slice(0, 30)}» (${donde})`;
        });
        if (quien) tapada.push(`${width} px al ${letra} %: ${quien}`);
      }
    }
    // @ac AC-42.15
    g.comprobar('los avisos de la mesa no tapan la campana', tapada.length === 0, tapada.join('; '));
    await pagina.setViewportSize({ width: 390, height: 844 });
    await pagina.evaluate(() => document.documentElement.style.setProperty('font-size', '100%', 'important'));
    await pantalla('el menú en la mesa', limpio);
    const laPantallaDeLaMesa = async () => {
      await limpio();
      await irALaMesa(pagina);
    };
    await pantalla('estás en la mesa', laPantallaDeLaMesa);
    await pantalla('cambiar mi nombre', async () => {
      await laPantallaDeLaMesa();
      await boton(/^Cambiar mi nombre/).click();
      await hoja.getByRole('button', { name: 'Guardar' }).waitFor();
    });
    const miMesa = async () => {
      await limpio();
      return abrirMiMesa(pagina);
    };
    await pantalla('agregar a alguien', async () => {
      await miMesa();
      await (await abrirAgregar(pagina)).getByText(/^Vence en/).waitFor();
    });
    await pantalla('mi mesa vacía', miMesa);
    // T-4.147 (AC-50.13): el círculo se queda a la vista aunque la fila no quepa, y recibe su toque al principio y al final.
    const sinCirculo = [];
    await miMesa();
    for (const width of [320, 390]) {
      for (const letra of [100, 200]) {
        await pagina.setViewportSize({ width, height: 844 });
        await pagina.evaluate((v) => document.documentElement.style.setProperty('font-size', `${v}%`, 'important'), letra);
        await g.esperarUnRato();
        sinCirculo.push(
          ...(await boton('Agregar a alguien').evaluate((circulo) => {
            const malos = [];
            let fila = circulo.parentElement;
            while (fila && !['auto', 'scroll'].includes(getComputedStyle(fila).overflowX)) fila = fila.parentElement;
            if (!fila || fila.closest('main[data-pagina]') === null) return ['la fila de las personas no se desliza'];
            for (const donde of [0, fila.scrollWidth]) {
              fila.scrollLeft = donde;
              const r = circulo.getBoundingClientRect();
              const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
              if (!circulo.contains(el)) malos.push(`${innerWidth} px al ${document.documentElement.style.fontSize}, con la fila en ${Math.round(fila.scrollLeft)}: ${el?.tagName ?? 'fuera de la pantalla'}`);
            }
            fila.scrollLeft = 0;
            return malos;
          })),
        );
      }
    }
    // @ac AC-50.13
    g.comprobar('«Agregar a alguien» se ve y se toca con la fila al principio y al final', sinCirculo.length === 0, sinCirculo.join('; '));
    await pagina.setViewportSize({ width: 390, height: 844 });
    await pagina.evaluate(() => document.documentElement.style.setProperty('font-size', '100%', 'important'));

    await largo.agregar(platilloId('Chile en nogada'), 2);
    await largo.agregar(platilloId('Esquites con tuétano'), 1);
    await peor.agregar(platilloId('Guacamole de la casa'), 1);
    await limpio();
    await ver('Chile en nogada').click();
    await boton('Agregar uno').click();
    await boton(/^Agregar · /).click();
    await pagina.getByText('Agregado a tu orden').waitFor();
    await boton('Volver al menú').click();
    await ver('Guacamole de la casa').click();
    await boton(/^Agregar · /).click();
    await pagina.getByText('Agregado a tu orden').waitFor();

    // Con el nombre largo en la orden que se arma (T-4.152): sólo en lo que lee este teléfono.
    const largoEnLaOrden = /\/api\/v1\/p\/(sesion|orden)(\/items\/[^/?]+)?$/;
    await pagina.route(largoEnLaOrden, async (ruta) => {
      const r = await ruta.fetch({ headers: { ...ruta.request().headers(), 'if-none-match': '' } });
      if (r.status() !== 200) return ruta.fulfill({ response: r });
      await ruta.fulfill({ response: r, body: (await r.text()).replaceAll('"Chile en nogada"', JSON.stringify(PLATILLO_LARGO)) });
    });
    await pantalla('mi mesa, armándose', async () => {
      const mia = await miMesa();
      await mia.getByText(PLATILLO_LARGO).first().waitFor();
      await abrirCantidadYNota(mia);
      const nota = mia.getByLabel('Nota para la cocina');
      await nota.fill('Sin cebolla y con el chile aparte, por favor');
      await nota.blur();
    });
    await pagina.unroute(largoEnLaOrden);
    await pantalla('mi mesa, la orden de otro', async () => {
      const suya = await miMesa();
      await suya.getByRole('button', { name: `Ver la orden de ${ALIAS_LARGO}` }).click();
      await suya.getByRole('heading', { name: `La orden de ${ALIAS_LARGO}` }).waitFor();
    });
    await pantalla('mi mesa, confirmada', async () => {
      await confirmarMiOrden(await miMesa());
      await boton('Cambiar orden').waitFor();
    });
    await largo.confirmar();
    await peor.confirmar();
    // T-4.131 (AC-12.7): debajo de la ronda, lo que pidió esta persona, con uno cancelado y un nombre largo.
    const suyo = await detalle(personal, 3);
    const guacamole = suyo.miembros
      .filter((m) => ![ALIAS_LARGO, ALIAS_PEOR].includes(m.alias))
      .flatMap((m) => m.cuenta.partidas)
      .find((p) => p.nombre === 'Guacamole de la casa');
    await delPersonal(personal, `/items/${guacamole.item_id}/cancelar`, { sesion_id: suyo.mesa.sesion_id });
    await pantalla('mi mesa, la orden enviada', async () => {
      await (await miMesa()).getByRole('list', { name: 'Lo que pediste en la orden 1' }).waitFor();
    });
    await atenderComandas(personal, 3);
    // El nombre largo se pone sólo en lo que lee este teléfono: cambiarlo en la base se colaba a las pantallas de las otras
    // secciones, que corren a la vez.
    const conNombreLargo = async (ruta) => {
      const r = await ruta.fetch({ headers: { ...ruta.request().headers(), 'if-none-match': '' } });
      if (r.status() !== 200) return ruta.fulfill({ response: r });
      const cuenta = await r.json();
      for (const p of cuenta.partidas) if (p.nombre === 'Chile en nogada') p.nombre = PLATILLO_LARGO;
      await ruta.fulfill({ response: r, json: cuenta });
    };
    await pagina.route('**/api/v1/p/cuenta', conNombreLargo);
    await pantalla('mi mesa, la orden en la cocina', async () => {
      const suya = await miMesa();
      await suya.getByRole('heading', { name: 'Tu comida se está preparando' }).waitFor();
      const pedido = suya.getByRole('list', { name: 'Lo que pediste en la orden 1' });
      await pedido.getByText(PLATILLO_LARGO).waitFor();
      await pedido.getByText(/cancelado por el personal/).waitFor();
    });
    await pagina.unroute('**/api/v1/p/cuenta', conNombreLargo);
    // Con la orden enviada, lo pedido llega después de abrir y mueve la página, que ignora los toques 600 ms (T-4.131):
    // antes de tocar algo en ella se espera a que haya llegado y a que pase la guarda (T-4.137).
    const miMesaQuieta = async () => {
      const suya = await miMesa();
      await suya.getByRole('list', { name: 'Lo que pediste en la orden 1' }).waitFor();
      await g.esperarUnRato();
      return suya;
    };
    await pantalla('la hoja de la campana', async () => {
      await miMesaQuieta();
      await abrirCampana(pagina);
    });
    await pantalla('el mesero avisado', async () => {
      await miMesaQuieta();
      await (await llamarAlMesero(pagina)).getByRole('button', { name: /^Mesero avisado\./ }).waitFor();
    });
    await pantalla('mi mesa, con el mesero avisado', async () => {
      await (await miMesaQuieta()).getByText(/^Mesero avisado · otra llamada/).waitFor();
    });
    await pantalla('mis ajustes', async () => {
      await (await miMesaQuieta()).getByRole('button', { name: 'Mis ajustes' }).click();
      await boton('Salir de la mesa').waitFor();
    });
    await pantalla('salir de la mesa, confirmar', async () => {
      await (await miMesaQuieta()).getByRole('button', { name: 'Mis ajustes' }).click();
      await boton('Salir de la mesa').click();
      await boton('Sí, salir de la mesa').waitFor();
    });

    // T-4.146 (AC-34.7): en otra pestaña pasó a otra mesa. El servidor no hace lo que se tocó y dice cuál es la suya, puesto a mano.
    // Lo hace otra persona, con su propio límite de 120 peticiones por minuto: a la de antes, que ya abrió catorce pantallas, le
    // quedaban unas pocas, y en una máquina rápida estas dos daban 429 (medido: hasta 139 en un minuto, contando las de la IP).
    await pagina.context().clearCookies();
    await pagina.evaluate(() => window.localStorage.clear());
    await sentarse(g, personal, 3);
    let enOtra = false;
    const siEsOtra = (contestar) => (ruta) => (enOtra ? contestar(ruta) : ruta.fallback());
    await pagina.route('**/api/v1/p/orden/items', (ruta) => {
      enOtra = true;
      return ruta.fulfill({ status: 409, json: { error: { codigo: 'SESION_NO_VIGENTE', mensaje: 'x', detalles: {} } } });
    });
    await pagina.route('**/api/v1/p/sesion', siEsOtra(async (ruta) => {
      const r = await ruta.fetch({ headers: { ...ruta.request().headers(), 'if-none-match': '' } });
      const e = await r.json();
      await ruta.fulfill({ response: r, json: { ...e, id: '00000000-0000-4000-8000-000000000012', mesa: { ...e.mesa, numero: 12 }, restaurante: { ...e.restaurante, nombre: RESTAURANTE_LARGO } } });
    }));
    await pagina.route('**/api/v1/p/mesa/ver', siEsOtra(async (ruta) => {
      const r = await ruta.fetch();
      await ruta.fulfill({ response: r, json: { ...(await r.json()), soy_comensal: false } });
    }));
    const tocarEnLaDeAntes = async (direccion) => {
      enOtra = false;
      await pagina.goto(`${origen}/m/${direccion}/menu`);
      await ver('Guacamole de la casa').click(); // el de arriba: bajar al pie de la carta recién abierta pierde toques en WebKit (`/pruebas`)
      await boton(/^Agregar · /).click();
      await pagina.getByText('Lo que acabas de tocar no se hizo.').waitFor();
    };
    await pantalla('ahora estás en otra mesa, y no se hizo', () => tocarEnLaDeAntes('mesa'));
    await pantalla('ya estás en otra mesa, y no se hizo', () => tocarEnLaDeAntes(codigo));
  };

  // ── La cuenta ───────────────────────────────────────────────────────────────────────────────────────────────
  const laCuenta = async (g) => {
    const { pagina, boton, hoja } = g;
    const pantalla = medir(g);
    const personal = await entrarElPersonal('Teléfono de la caja');
    const { ver, menu } = carta(g, 5);
    await sentarse(g, personal, 5);
    const ana = await acompanante(personal, 5, 'Ana Sofía de la Garza');
    await ana.agregar(platilloId('Mole negro de Oaxaca'), 1);
    await ana.agregar(platilloId('Esquites con tuétano'), 2);
    await ana.confirmar();
    const agregar = async (nombre) => {
      await menu();
      await sinAvisos(g, 1);
      await ver(nombre).click();
      await boton(/^Agregar · /).click();
      await pagina.getByText('Agregado a tu orden').waitFor();
    };
    await agregar('Chile en nogada');
    g.titulo('12. La cuenta');
    const miCuenta = () => abrirElCierre(g, 5);
    await pantalla('cerrar mi cuenta, con platillos sin confirmar', async () => {
      const cuenta = await miCuenta();
      await cuenta.getByRole('button', { name: 'Cerrar mi cuenta' }).click();
      await cuenta.getByText('Tienes platillos sin confirmar en tu orden. ¿Qué hacemos con ellos?').waitFor();
    });
    await menu();
    const suMesa = await abrirMiMesa(pagina);
    await confirmarMiOrden(suMesa);
    await suMesa.getByRole('button', { name: 'Ver cómo va mi orden' }).waitFor();
    await atenderComandas(personal, 5, true);
    await pantalla('cerrar mi cuenta', miCuenta);
    await pantalla('cerrar mi cuenta, otra propina', async () => {
      const cuenta = await miCuenta();
      await cuenta.getByRole('button', { name: 'Otra' }).click();
      await cuenta.getByRole('button', { name: 'Aplicar propina' }).waitFor();
    });

    // Ana «perdió su lugar»: su cuenta queda en la mesa.
    const d = await detalle(personal, 5);
    const deAna = d.miembros.find((m) => m.alias === 'Ana Sofía de la Garza');
    await delPersonal(personal, `/miembros/${deAna.id}/flotante`, { sesion_id: d.mesa.sesion_id });
    await pantalla('la cuenta que quedó en la mesa, en mi mesa', async () => {
      await menu();
      await sinAvisos(g, 1);
      await (await abrirMiMesa(pagina)).getByRole('button', { name: /^Yo pago la de / }).waitFor();
    });
    await pantalla('la cuenta que quedó en la mesa, en mi cuenta', async () => {
      await (await miCuenta()).getByRole('button', { name: /^Yo pago la de / }).waitFor();
    });
    const confirmar = async () => {
      await (await miCuenta()).getByRole('button', { name: /^Yo pago la de / }).click();
      await pagina.getByRole('heading', { name: /^¿Pagas tú la cuenta de / }).waitFor();
    };
    await pantalla('yo pago la de otra persona', confirmar);
    // Lo que abre la cuenta va dentro de su paso: un rojo fuera tiraba los pasos que quedaban del grupo (T-4.137).
    await pantalla('lo de la otra persona, en mi cuenta', async () => {
      await confirmar();
      await g.esperarUnRato();
      await boton(/^Yo pago la de .*\(/).click();
      await pagina.getByText(/^Listo: la cuenta de /).waitFor();
      await miCuenta();
    });
  };

  /** «Mi mesa» y desde ahí «Cerrar mi cuenta», en la página o en la campana: la página de la cuenta, abierta y ya atendiendo. */
  const abrirElCierre = async (g, numero) => {
    await carta(g, numero).menu();
    await sinAvisos(g, 1);
    await abrirMiMesa(g.pagina);
    // Lo pedido puede llegar justo ahora y mover la página, que entonces ignora los toques 600 ms (T-4.131): se toca otra
    // vez, como una persona. `botonDeCerrar` busca sólo en «Mi mesa» y en la campana: la página de la cuenta tiene otro botón
    // con ese nombre, que sí la cierra.
    const laCuentaAbierta = g.pagina.getByRole('main', { name: 'Cerrar mi cuenta' });
    const desglose = laCuentaAbierta.getByRole('region', { name: 'Desglose' });
    // Qué pasó con cada toque: sin esto un rojo aquí no dice si no se dio, si la página lo ignoró o si no abrió nada (T-4.137).
    const toques = new Map();
    // Del registro de Playwright, lo que dice por qué no llegó a tocar: sin las líneas de «reintento» y sin repetir.
    const porQue = (e) => {
      const lineas = String(e.message).replace(/\x1b\[[\d;]*m/g, '').split('\n').map((l) => l.trim().replace(/^- /, '').replace(/^\d+ × /, ''));
      const dicen = lineas.filter((l) => l && l !== 'Call log:' && !/^(retrying|waiting \d+ms|attempting)/.test(l));
      return [...new Set(dicen)].slice(-3).join(', ');
    };
    const empezo = Date.now();
    let primerDado = null;
    // Un toque que Playwright no llega a dar es del guion o de la máquina: se insiste lo que espera el resto. Uno dado que no
    // abre nada le pasaría igual a una persona: se tolera lo que la página ignora al moverse y, a los 2 s del primero, es rojo.
    // Lo que esto no vigila: con esa guarda puesta a 10 s en una copia el paso no cae, porque aquí la hoja no crecía después de
    // abrirse. Armada al abrirla, sí: 17 toques dados en 2 s y rojo (T-4.137).
    await esperarA(
      async () => {
        if ((await laCuentaAbierta.count()) > 0) return true;
        if (primerDado !== null && Date.now() - primerDado > 2_000) return true;
        const antes = Date.now() - empezo;
        const cerrar = await botonDeCerrar(g.pagina);
        const como = cerrar
          ? await cerrar.click({ timeout: 3000 }).then(
              () => 'dado',
              (e) => `no dado: ${porQue(e)}`,
            )
          : 'no está ni en la página ni en la campana';
        if (como === 'dado') primerDado ??= Date.now();
        const previo = toques.get(como);
        toques.set(como, { veces: (previo?.veces ?? 0) + 1, primero: previo?.primero ?? antes, ultimo: Date.now() - empezo });
        return false;
      },
      { plazo: 20_000 },
    );
    await (async () => {
      // Con `count()`, que no tiene plazo: con el hilo de la página ocupado pintándola, un `waitFor` corto vencía con
      // la cuenta ya abierta.
      if ((await laCuentaAbierta.count()) === 0) throw new Error('la página «Cerrar mi cuenta» no se abrió');
      await desglose.waitFor();
    })().catch(async (e) => {
      const dichos = [...toques].map(([como, t]) => `${t.veces} × ${como} (de ${t.primero} a ${t.ultimo} ms)`);
      e.message += `\nToques a «Cerrar mi cuenta»: ${dichos.join('; ') || 'ninguno'} · ${await cuadrosPorSegundo(g.pagina)} cuadros por segundo`;
      throw e;
    });
    await g.esperarUnRato();
    return laCuentaAbierta;
  };

  /** Playwright no toca hasta ver el botón quieto en dos cuadros seguidos: cuántos pinta esta página. */
  const cuadrosPorSegundo = (pagina) =>
    pagina.evaluate(
      () =>
        new Promise((decir) => {
          let cuadros = 0;
          const contar = () => {
            cuadros += 1;
            requestAnimationFrame(contar);
          };
          requestAnimationFrame(contar);
          // Con un reloj, no con los cuadros: si no llega ninguno, también contesta.
          setTimeout(() => decir(cuadros * 2), 500);
        }),
    );

  // ── La cuenta ya cerrada ────────────────────────────────────────────────────────────────────────────────────
  const laCaja = async (g) => {
    const { pagina } = g;
    const pantalla = medir(g);
    const personal = await entrarElPersonal('Teléfono de la salida');
    g.titulo('13. La cuenta cerrada');
    const abrirCuenta = async () => {
      await carta(g, 7).menu();
      await sinAvisos(g, 1);
      const cuenta = await abrirMiCuenta(pagina);
      await cuenta.getByRole('region', { name: 'Para enseñar al mesero' }).waitFor();
      return cuenta;
    };
    await pantalla('la cuenta cerrada', async () => {
      // La preparación va dentro del paso: fuera, un rojo al abrir la cuenta se llevaba los pasos de todo el grupo (T-4.137).
      await sentarse(g, personal, 7);
      await agregarEn(g, 7, 'Chile en nogada');
      await carta(g, 7).menu();
      const suMesa = await abrirMiMesa(pagina);
      await confirmarMiOrden(suMesa);
      await suMesa.getByRole('button', { name: 'Ver cómo va mi orden' }).waitFor();
      await atenderComandas(personal, 7, true);
      const porCerrar = await abrirElCierre(g, 7);
      await porCerrar.getByRole('button', { name: 'Cerrar mi cuenta' }).click();
      await pagina.getByRole('region', { name: 'Para enseñar al mesero' }).waitFor();
      // T-4.131 (AC-37.10).
      await (await abrirCuenta()).getByText('Enséñale esta pantalla a tu mesero para pagar.').waitFor();
    });
    await pantalla('avisaste que pagaste', async () => {
      const cuenta = await abrirCuenta();
      await cuenta.getByRole('button', { name: 'Ya pagué' }).click();
      await cuenta.getByText('Avisamos a tu mesero que ya pagaste. Él lo confirma.').waitFor();
    });
    await pantalla('el pago validado', async () => {
      const antes = await detalle(personal, 7);
      await delPersonal(personal, `/miembros/${antes.miembros[0].id}/pago/validar`, { sesion_id: antes.mesa.sesion_id });
      await abrirCuenta();
    });

    // Otra visita, en otra mesa y con el teléfono como nuevo: el personal cierra la cuenta y su página se abre sola.
    await pagina.evaluate(() => localStorage.clear());
    await pagina.context().clearCookies();
    await sentarse(g, personal, 6);
    await agregarEn(g, 6, 'Chile en nogada');
    const d6 = await detalle(personal, 6);
    await delPersonal(personal, `/miembros/${d6.miembros[0].id}/cuenta/cerrar`, { sesion_id: d6.mesa.sesion_id });
    await pantalla('el personal cerró mi cuenta', async () => {
      await carta(g, 6).menu();
      await pagina.getByRole('main', { name: 'Mi cuenta' }).getByRole('region', { name: 'Para enseñar al mesero' }).waitFor();
    });
  };

  // ── Con los textos legales publicados (T-4.114, ADR-027) ────────────────────────────────────────────────────────
  const conLosTextos = async (g) => {
    const { pagina, boton, hoja } = g;
    const pantalla = medir(g);
    const { menu } = carta(g, 8);
    const enlaces = pagina.getByRole('navigation', { name: 'Textos legales' });
    const interruptor = pagina.getByRole('switch', { name: 'Contar cómo uso el menú y si entro con el wifi' });
    /** Vuelve a ponerlos: `retenidos` no los deja llegar hasta que se llama a lo que devuelve. */
    const poner = async (retenidos = false) => {
      await pagina.unrouteAll({ behavior: 'ignoreErrors' });
      let llegan = () => {};
      await conTextos(pagina, textos, retenidos ? new Promise((sigue) => (llegan = sigue)) : undefined);
      return llegan;
    };
    await poner();
    const personal = await entrarElPersonal('Teléfono de los textos');
    g.titulo('14. Con los textos legales publicados');
    await pantalla('la portada, con los textos', async () => {
      await pagina.goto(`${origen}/`);
      await enlaces.waitFor();
    });
    const pie = async () => {
      await menu();
      await enlaces.waitFor({ state: 'attached' });
    };
    await g.pantalla('el pie del menú, con los textos', pie, 'footer', { comensal: true });
    const unirme = async () => {
      await pie();
      await boton(/^Unirme a la mesa \d+$/).click();
      await interruptor.waitFor();
    };
    await pantalla('unirme, con los textos', unirme);
    await pantalla('unirme con un código que no es, con los textos', async () => {
      await unirme();
      await g.esperarUnRato();
      await hoja.getByLabel('Las seis cifras de la entrada').fill('000000');
      await hoja.getByRole('button', { name: 'Entrar a la mesa' }).click();
      await hoja.getByText('Ese código no es.').waitFor();
    });
    // La entrada sin código se pone sólo en lo que lee este teléfono: en la base la verían las otras secciones.
    await pagina.route('**/api/v1/p/mesa/ver', async (r) => {
      const respuesta = await r.fetch();
      await r.fulfill({ response: respuesta, json: { ...(await respuesta.json()), variante: 'comoda' } });
    });
    await pantalla('unirme sin código, con los textos', async () => {
      await unirme();
      if ((await hoja.getByLabel('Las seis cifras de la entrada').count()) > 0) throw new Error('pide las cifras');
    });
    await poner();
    const { rutaLlave } = await personal.darEntrada(8);
    await pantalla('la entrada de una llave, con los textos', async () => {
      await pagina.goto(`${origen}${rutaLlave}`);
      await interruptor.waitFor();
    });
    await pagina.route('**/api/v1/p/sesion/entrar', (r) =>
      r.fulfill({
        status: 409,
        json: { error: { codigo: 'YA_EN_OTRA_MESA', mensaje: 'x', detalles: { restaurante: { nombre: RESTAURANTE_LARGO, slug: SLUG }, mesa_numero: 12, puede_cambiarse: true, puede_llamar: true } } },
      }),
    );
    await pantalla('cambiarme de mesa, con los textos', async () => {
      await pagina.goto(`${origen}${rutaLlave}`);
      await g.esperarUnRato();
      await boton('Unirme a la mesa').click();
      await boton('Cambiarme a esta mesa').waitFor();
      await interruptor.waitFor();
    });

    // El aviso que llega ya en la mesa, a un teléfono que no lo ha visto.
    await pagina.evaluate(() => localStorage.clear());
    const llegan = await poner(true);
    await sentarse(g, personal, 8);
    llegan();
    const tarjeta = async () => {
      await menu();
      await boton('Leer el aviso').waitFor();
    };
    await pantalla('el aviso que llegó tarde, su tarjeta', tarjeta);
    await agregarEn(g, 8, 'Guacamole de la casa');
    await pantalla('la nota para la cocina, con los textos', async () => {
      await tarjeta();
      const mia = await abrirMiMesa(pagina);
      await abrirCantidadYNota(mia);
      await mia.getByText(/^La leen tu mesa y el personal\. ./).waitFor();
    });
    await pantalla('el aviso que llegó tarde, entero', async () => {
      // Leído una vez no vuelve a salir: se olvida para poder abrirlo de nuevo.
      await pagina.evaluate(() => localStorage.removeItem('carta:aviso:v1'));
      await tarjeta();
      await g.esperarUnRato();
      await boton('Leer el aviso').click();
      await hoja.getByRole('button', { name: 'Entendido' }).waitFor();
    });
  };

  async function agregarEn(g, numero, nombre) {
    const { menu, ver } = carta(g, numero);
    await menu();
    await ver(nombre).click();
    await g.boton(/^Agregar · /).click();
    await g.pagina.getByText('Agregado a tu orden').waitFor();
  }

  return [visitante, laMesa, laCuenta, laCaja, conLosTextos];
}
