// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { beforeEach, afterEach, describe, expect, it } from 'vitest';

import { aparatosYPinesEnClaro, compararCobros, compararComanda, compararConsumo, compararPlatillos, compararPropinas, compararVistas, leerComanda, propinaDelPlan } from '../scripts/noche-cuenta.mjs';
import { huella, leerArgumentos, planear, type Plan } from '../scripts/noche-plan.mjs';
import { CONOCIDOS, crearRevisor, crearVigia, erroresDelRegistro, rutaDe, salidaOcupada, TAPAR } from '../scripts/noche-vigia.mjs';

// T-4.67: las reglas de la noche simulada que se pueden probar sin navegador. La noche entera es `scripts/noche.mjs`.
const SEMILLAS = [...Array(300)].map((_, i) => i);
const delId = (plan: Plan, id: string) => plan.comensales.find((c) => c.id === id)!;

describe('el plan de la noche', () => {
  // @ac AC-46.1
  it('sienta doce comensales en cuatro mesas de tres y deja otra para llenarla', () => {
    for (const semilla of SEMILLAS) {
      const plan = planear(semilla, 21);
      expect(new Set([...plan.mesas, plan.llena]).size).toBe(5);
      expect(plan.comensales).toHaveLength(12);
      for (let m = 0; m < 4; m += 1) {
        const deLaMesa = plan.comensales.filter((c) => c.mesa === m);
        expect(deLaMesa).toHaveLength(3);
        // Cada mesa manda dos comandas.
        expect(deLaMesa.some((c) => c.ronda2.length > 0)).toBe(true);
      }
    }
  });

  // @ac AC-46.3
  it('reparte los ocho tropiezos: cada uno con su persona, y el platillo agotado sólo lo piden quienes lo sufren', () => {
    for (const semilla of SEMILLAS) {
      const plan = planear(semilla, 21);
      const t = plan.tropiezos;
      const solos = [t.codigoVencido, t.mesaLlena, t.recarga, t.sesionBorrada, t.dobleToque, t.sinRed, ...t.agotado.quienes];
      expect(new Set(solos).size).toBe(8);
      const repetida = plan.comensales.filter((c) => c.mesa === plan.mesaRepetida).map((c) => c.nombre);
      expect(new Set(repetida).size).toBe(2);
      expect(new Set(plan.comensales.map((c) => c.nombre)).size).toBe(11);
      for (const c of plan.comensales) {
        const suyo = t.agotado.quienes.includes(c.id);
        expect(c.ronda1.includes(t.agotado.platillo)).toBe(suyo);
        expect([...c.ronda2, ...t.agotado.reemplazos]).not.toContain(t.agotado.platillo);
      }
      // La cuenta que se queda en la mesa: dos personas de la misma, sin nombres repetidos ni lugar borrado.
      const [deja, toma] = [delId(plan, plan.cuenta.deja), delId(plan, plan.cuenta.toma)];
      expect(deja.id).not.toBe(toma.id);
      expect(deja.mesa).toBe(toma.mesa);
      expect(deja.mesa).not.toBe(plan.mesaRepetida);
      expect(deja.mesa).not.toBe(delId(plan, t.sesionBorrada).mesa);
      expect(plan.porCompanero).not.toBe(delId(plan, t.codigoVencido).mesa);
      expect(new Set(plan.comensales.map((c) => (c.propina.tipo === 'otra' ? 'Otra' : c.propina.texto))).size).toBe(5);
    }
  });

  // @ac AC-46.5
  it('la misma semilla da el mismo plan y otra semilla, otro', () => {
    expect(planear(7, 21)).toEqual(planear(7, 21));
    expect(planear(7, 21)).not.toEqual(planear(8, 21));
    expect(huella(['a', 'b'])).toBe(huella(['a', 'b']));
    expect(huella(['a', 'b'])).not.toBe(huella(['b', 'a']));
  });

  // @ac AC-46.9
  it('no admite ninguna dirección: la de fuera se niega diciendo que no es esta máquina', () => {
    expect(() => leerArgumentos(['--direccion', 'https://staging.ejemplo.com'])).toThrow(/no es esta máquina.*nunca contra staging/s);
    expect(() => leerArgumentos(['https://carta.ejemplo.com/staff/x'])).toThrow(/carta\.ejemplo\.com no es esta máquina/);
    expect(() => leerArgumentos(['--direccion=http://localhost.ejemplo.com'])).toThrow(/no es esta máquina/);
    expect(() => leerArgumentos(['--direccion', 'http://localhost:8000'])).toThrow(/no recibe ninguna dirección, tampoco una local/);
    expect(() => leerArgumentos(['--puerto', '80'])).toThrow(/No conozco/);
    expect(leerArgumentos(['--semilla', '42', '--salida', 'x'])).toEqual({ semilla: 42, salida: 'x' });
    expect(() => leerArgumentos(['--semilla', '-1'])).toThrow(/entero/);
  });
});

describe('la cuenta final', () => {
  const confirmados = new Map([
    ['ana|Flan', 1],
    ['beto|Sopa', 2],
  ]);
  const platillos = (enComandas: [string, number][], esperadas = 3, delTelefono = confirmados) =>
    compararPlatillos({ confirmados: delTelefono, enComandas: new Map(enComandas), esperadas });

  // @ac AC-46.2
  it('cada platillo confirmado está en las comandas, ni uno menos ni uno más', () => {
    expect(platillos([...confirmados]).bien).toBe(true);
    expect(platillos([['ana|Flan', 1]]).distintos).toEqual([{ clave: 'beto|Sopa', telefono: 2, comandas: 0 }]);
    expect(platillos([['ana|Flan', 2], ['beto|Sopa', 2]]).bien).toBe(false);
    expect(platillos([...confirmados, ['caro|Té', 1]]).bien).toBe(false);
    // Teléfono y comandas de acuerdo, pero se pidió menos de lo que el plan mandaba.
    expect(platillos([...confirmados], 4).bien).toBe(false);
    // Nadie pidió nada: cero contra cero no es verde.
    expect(platillos([], 0, new Map()).bien).toBe(false);
    expect(platillos([], 3, new Map()).bien).toBe(false);
  });

  const visto = new Map([
    ['ana', 12_000],
    ['beto', 9_900],
  ]);
  const cobros = (cobrados: [string, number][], cuentas = 2, antes = visto, despues = new Map(cobrados)) =>
    compararCobros({ antes, vistos: despues, cobrados: new Map(cobrados), cuentas });

  // @ac AC-46.2
  it('lo cobrado es lo que vio cada persona antes de pagar y lo que ve después', () => {
    expect(cobros([...visto]).bien).toBe(true);
    expect(cobros([['ana', 12_000]], 2, visto, visto).distintos).toEqual([{ persona: 'beto', antes: 9_900, visto: 9_900, cobrado: null }]);
    expect(cobros([...visto], 3).bien).toBe(false);
    expect(compararCobros({ antes: new Map(), vistos: new Map(), cobrados: new Map(), cuentas: 0 }).bien).toBe(false);
    // Sin lo de antes no hay con qué comparar, aunque lo demás cuadre.
    expect(cobros([...visto], 2, new Map()).bien).toBe(false);
  });

  // @ac AC-46.2
  it('un importe que cambia al validar es un descuadre', () => {
    // La persona vio $99.00; al validar se cobran $149.00 y su pantalla de después ya dice $149.00.
    const cobrados: [string, number][] = [['ana', 12_000], ['beto', 14_900]];
    expect(cobros(cobrados).distintos).toEqual([{ persona: 'beto', antes: 9_900, visto: 14_900, cobrado: 14_900 }]);
    // Y al revés: la base guarda lo de antes pero la pantalla de después enseña otra cosa.
    expect(cobros([...visto], 2, visto, new Map(cobrados)).distintos).toEqual([{ persona: 'beto', antes: 9_900, visto: 14_900, cobrado: 9_900 }]);
  });

  // @ac AC-46.2
  it('en cada mesa lo cobrado es la suma de sus comandas, y dice cuánto falta', () => {
    const mesa = (numero: number, enComandas: number, cobrado = enComandas) => ({ mesa: numero, enComandas, cobrado });
    expect(compararConsumo({ mesas: [mesa(1, 500), mesa(2, 900)], cuantas: 2 }).bien).toBe(true);
    expect(compararConsumo({ mesas: [mesa(1, 500), mesa(2, 900, 700)], cuantas: 2 }).descuadres).toEqual([{ mesa: 2, enComandas: 900, cobrado: 700, falta: 200 }]);
    expect(compararConsumo({ mesas: [mesa(1, 500, 600)], cuantas: 1 }).bien).toBe(false);
    expect(compararConsumo({ mesas: [mesa(1, 500)], cuantas: 2 }).bien).toBe(false);
    expect(compararConsumo({ mesas: [mesa(1, 0)], cuantas: 1 }).bien).toBe(false);
  });

  // @ac AC-46.2
  it('la propina que quedó es la que el plan mandaba elegir', () => {
    expect(propinaDelPlan({ tipo: 'porcentaje', texto: '15 %' }, 9_930)).toBe(1_490);
    expect(propinaDelPlan({ tipo: 'porcentaje', texto: 'Sin propina' }, 9_930)).toBe(0);
    expect(propinaDelPlan({ tipo: 'otra', pesos: 35 }, 9_930)).toBe(3_500);
    const elegidas = new Map([['ana', 1_490]]);
    expect(compararPropinas({ elegidas, cobradas: new Map([['ana', 1_490]]), cuentas: 1 }).bien).toBe(true);
    expect(compararPropinas({ elegidas, cobradas: new Map([['ana', 6_490]]), cuentas: 1 }).distintos).toEqual([{ persona: 'ana', elegida: 1_490, cobrada: 6_490 }]);
    expect(compararPropinas({ elegidas, cobradas: new Map(), cuentas: 1 }).bien).toBe(false);
    expect(compararPropinas({ elegidas: new Map(), cobradas: new Map(), cuentas: 0 }).bien).toBe(false);
  });

  // @ac AC-46.2
  it('el personal ve en la comanda lo que la mesa confirmó, ni menos ni más', () => {
    const esperada: { alias: string; platillos: Record<string, number> }[] = [
      { alias: 'Ana', platillos: { Flan: 1, Sopa: 2 } },
      { alias: 'Ana', platillos: { Flan: 1 } },
    ];
    const vista = (grupos: { alias: string; lineas: string[] }[]) => compararComanda({ vista: leerComanda(grupos), esperada });
    const bien = [
      { alias: 'Ana', lineas: ['1 × Flan'] },
      { alias: 'Ana', lineas: ['2 × Sopa', '1 × Flan'] },
    ];
    expect(vista(bien).bien).toBe(true);
    // Sin el primer platillo de la comanda.
    expect(vista([{ alias: 'Ana', lineas: ['1 × Flan'] }, { alias: 'Ana', lineas: ['1 × Flan'] }])).toEqual({ faltan: ['Ana: 1 × Flan, 2 × Sopa'], sobran: ['Ana: 1 × Flan'], bien: false });
    expect(vista([bien[0]!]).bien).toBe(false);
    expect(vista([...bien, { alias: 'Beto', lineas: ['1 × Té'] }]).sobran).toEqual(['Beto: 1 × Té']);
    expect(vista([bien[0]!, { alias: 'Ana', lineas: ['2 × Sopa', '1 × Flan (cancelado)'] }]).bien).toBe(false);
    expect(compararComanda({ vista: [], esperada: [] }).bien).toBe(false);
  });
});

describe('lo que cada teléfono recibe', () => {
  const miembros = new Map([
    ['a', 's1'],
    ['b', 's1'],
    ['x', 's2'],
  ]);
  const comandas = new Map([
    ['c1', 's1'],
    ['c2', 's2'],
  ]);
  const telefonos = new Map([['Ana', { numero: 3, propios: ['a'], companeros: ['a', 'b'] }]]);
  const lectura = { quien: 'Ana', sesion: 's1', mesa: 3, yo: 'a', miembros: ['a', 'b'], comandas: ['c1'] };
  const vistas = (...lecturas: (typeof lectura)[]) => compararVistas({ lecturas, miembros, comandas, telefonos });

  // @ac AC-46.2
  it('es sólo lo de su mesa: ni comensales, ni comandas, ni el «yo» de otra', () => {
    expect(vistas(lectura)).toEqual({ ajenas: [], sinComprobar: [], bien: true });
    const malas = [
      { ...lectura, miembros: ['a', 'b', 'x'] },
      { ...lectura, comandas: ['c1', 'c2'] },
      { ...lectura, yo: 'b' },
      { ...lectura, mesa: 4 },
      { ...lectura, sesion: 's2' },
    ];
    for (const mala of malas) expect(vistas(lectura, mala).bien, JSON.stringify(mala)).toBe(false);
    expect(vistas(lectura, malas[0]!, malas[0]!).ajenas).toEqual([{ quien: 'Ana', fallos: ['recibió 1 comensal(es) de otra mesa'], veces: 2 }]);
  });

  // @ac AC-46.2
  it('un teléfono del que no se leyó nada, o que nunca vio a sus compañeros, no quedó comprobado', () => {
    expect(vistas()).toEqual({ ajenas: [], sinComprobar: ['Ana'], bien: false });
    expect(vistas({ ...lectura, miembros: ['a'] }).sinComprobar).toEqual(['Ana']);
    expect(compararVistas({ lecturas: [], miembros, comandas, telefonos: new Map() }).bien).toBe(false);
  });
});

/** Un teléfono de mentira: guarda a quién avisar y deja provocar lo que un navegador mandaría. */
function telefono() {
  const oyentes = new Map<string, (dato: unknown) => void>();
  const fotos: { mask: string[] }[] = [];
  const pagina = {
    on: (evento: string, oyente: (dato: unknown) => void) => oyentes.set(evento, oyente),
    url: () => 'http://localhost/m/abc',
    locator: (selector: string) => selector,
    screenshot: (opciones: { mask: string[] }) => {
      fotos.push(opciones);
      return Promise.resolve();
    },
  };
  const BASE = 'https://localhost:1';
  return {
    pagina,
    fotos,
    responde: (ruta: string, estado: number, metodo = 'POST') =>
      oyentes.get('response')!({ status: () => estado, url: () => BASE + ruta, request: () => ({ method: () => metodo }) }),
    seCae: (ruta: string, errorText = 'net::ERR_INTERNET_DISCONNECTED', metodo = 'POST') =>
      oyentes.get('requestfailed')!({ failure: () => ({ errorText }), url: () => BASE + ruta, method: () => metodo }),
    consola: (texto: string, ruta = '/x.js') => oyentes.get('console')!({ type: () => 'error', text: () => texto, location: () => ({ url: BASE + ruta }) }),
    lanza: (texto: string) => oyentes.get('pageerror')!(new Error(texto)),
  };
}

function vigiaCon(quien = 'Beto') {
  const vigia = crearVigia({ carpetaDeCapturas: '/sin-usar', decir: () => {} });
  const t = telefono();
  vigia.vigilar(t.pagina as never, quien);
  return { vigia, t };
}

const CONFIRMAR = '/api/v1/p/orden/confirmar';

describe('lo que mira la noche mientras corre', () => {
  // @ac AC-46.4
  it('un error de servidor, de consola o de página que nadie declaró sobra, con su paso, quién y captura', async () => {
    const { vigia, t } = vigiaCon('Marisol (capitana)');
    vigia.paso('el personal valida los pagos');
    t.responde('/api/v1/op/miembros/0f0e0d0c-0b0a-4908-8706-050403020100/pago/validar', 500);
    t.consola('TypeError: x is undefined');
    t.lanza('se rompió');
    const { sobran, deServidor } = await vigia.revisar();
    expect(deServidor).toBe(1);
    expect(sobran).toHaveLength(3);
    expect(sobran[0]).toMatch(/\[el personal valida los pagos\] Marisol \(capitana\): http POST \/api\/v1\/op\/miembros\/:id\/pago\/validar 500 · captura 01-/);
  });

  // @ac AC-46.4
  it('el mismo error repetido sale una vez, con cuántas veces y una sola captura', async () => {
    const { vigia, t } = vigiaCon();
    for (let i = 0; i < 3; i += 1) t.responde(CONFIRMAR, 503);
    const { sobran, deServidor } = await vigia.revisar();
    expect(sobran).toEqual([expect.stringContaining('503 ×3')]);
    expect(deServidor).toBe(3);
    expect(t.fotos).toHaveLength(1);
  });

  // @ac AC-46.3
  it('un error declarado se admite las veces declaradas, y «sin red» no tapa un 500 en la misma ruta', async () => {
    const { vigia, t } = vigiaCon();
    vigia.esperar({ quien: 'Beto', tipo: 'red', metodo: 'POST', ruta: CONFIRMAR, motivo: 'tropiezo: sin red' });
    t.seCae(CONFIRMAR);
    t.responde(CONFIRMAR, 500);
    t.seCae(CONFIRMAR);
    const { sobran, faltan, vistos, deServidor } = await vigia.revisar();
    expect(vistos).toEqual([expect.stringContaining('×1 — tropiezo: sin red')]);
    expect(faltan).toEqual([]);
    expect(deServidor).toBe(1);
    expect(sobran).toHaveLength(2);
  });

  // @ac AC-46.3
  it('un tropiezo que no llegó a provocarse falta, y el de otra persona u otro paso no cuenta por él', async () => {
    const { vigia, t } = vigiaCon();
    vigia.paso('entran');
    vigia.esperar({ quien: 'Ana', metodo: 'POST', ruta: CONFIRMAR, estado: 409, motivo: 'tropiezo: agotado' });
    vigia.esperar({ quien: 'Beto', metodo: 'POST', ruta: CONFIRMAR, estado: 409, pasos: ['ronda 1'], motivo: 'tropiezo: agotado' });
    t.responde(CONFIRMAR, 409);
    const { sobran, faltan } = await vigia.revisar();
    expect(sobran).toHaveLength(1);
    expect(faltan).toEqual([expect.stringContaining('se esperaba 1, hubo 0'), expect.stringContaining('se esperaba 1, hubo 0')]);
  });

  // @ac AC-46.3
  it('una declaración vale sólo para su estado y su método', async () => {
    const { vigia, t } = vigiaCon();
    vigia.esperar({ quien: 'Beto', metodo: 'POST', ruta: CONFIRMAR, estado: 409, veces: [0, 9], motivo: 'tropiezo: agotado' });
    t.responde(CONFIRMAR, 500);
    t.responde(CONFIRMAR, 409, 'GET');
    t.responde(CONFIRMAR, 409);
    const { sobran, vistos } = await vigia.revisar();
    expect(vistos).toEqual([expect.stringContaining('×1')]);
    expect(sobran).toEqual([expect.stringContaining(`POST ${CONFIRMAR} 500`), expect.stringContaining(`GET ${CONFIRMAR} 409`)]);
  });

  // @ac AC-46.4
  it('una petición que no salió y nadie provocó sobra', async () => {
    const { vigia, t } = vigiaCon();
    t.seCae(CONFIRMAR, 'net::ERR_CONNECTION_REFUSED');
    expect((await vigia.revisar()).sobran).toEqual([expect.stringContaining(`red POST ${CONFIRMAR} «net::ERR_CONNECTION_REFUSED»`)]);
  });

  // @ac AC-46.4
  it('una carga fallida de la consola sólo se calla si hubo una respuesta o una petición caída que la explique', async () => {
    const sola = vigiaCon();
    sola.t.consola('Failed to load resource: the server responded with a status of 500', CONFIRMAR);
    expect((await sola.vigia.revisar()).sobran).toEqual([expect.stringContaining('consola')]);

    const explicada = vigiaCon();
    explicada.vigia.esperar({ quien: 'Beto', ruta: CONFIRMAR, estado: 409, motivo: 'tropiezo: agotado' });
    explicada.t.responde(CONFIRMAR, 409);
    explicada.t.consola('Failed to load resource: the server responded with a status of 409', CONFIRMAR);
    expect((await explicada.vigia.revisar()).sobran).toEqual([]);
    // Una respuesta explica una línea, no dos.
    const dos = vigiaCon();
    dos.vigia.esperar({ quien: 'Beto', ruta: CONFIRMAR, estado: 409, motivo: 'tropiezo: agotado' });
    dos.t.responde(CONFIRMAR, 409);
    dos.t.consola('Failed to load resource: 409', CONFIRMAR);
    dos.t.consola('Failed to load resource: 409', CONFIRMAR);
    expect((await dos.vigia.revisar()).sobran).toHaveLength(1);
  }, 15_000);

  it('lo cancelado al recargar no es un error', async () => {
    const { vigia, t } = vigiaCon();
    t.seCae('/api/v1/p/sesion', 'net::ERR_ABORTED', 'GET');
    expect((await vigia.revisar()).sobran).toEqual([]);
  });

  // @ac AC-46.4
  it('el registro del servidor con un error o una traza se ve', () => {
    const registro = ['INFO:     listo', '{"nivel":"INFO","mensaje":"ok"}', '{"nivel":"ERROR","mensaje":"x"}', 'Traceback (most recent call last):'].join('\n');
    expect(erroresDelRegistro(registro)).toHaveLength(2);
    expect(erroresDelRegistro('{"nivel":"WARNING","mensaje":"x"}\n')).toEqual([]);
  });

  // @ac AC-46.10
  it('las capturas tapan las cifras, los códigos, los QR y lo escrito, y la ruta no lleva el código de la mesa', () => {
    const { vigia, t } = vigiaCon();
    vigia.capturar(t.pagina as never, 'dar entrada');
    expect(t.fotos[0]!.mask).toEqual(TAPAR);
    // Una hoja a media animación deja ver media cifra fuera de la tapa; y la opción `style` la bloquea la CSP.
    expect(t.fotos[0]).toMatchObject({ animations: 'disabled' });
    expect(t.fotos[0]).not.toHaveProperty('style');
    for (const selector of ['[aria-label*="ifras"]', '[aria-label^="Código "]', '[aria-label*="Código QR"]', 'input', 'video', 'canvas']) {
      expect(TAPAR).toContain(selector);
    }
    expect(rutaDe('https://localhost:1/m/abcdefabcdef/menu')).toBe('/m/:codigo/menu');
  });

  // @ac AC-46.10
  it('un código de aparato o un PIN en lo guardado se señala sin repetirlo', () => {
    const codigo = ['ABCD', 'EFGH'].join('-');
    expect(aparatosYPinesEnClaro(`el aparato ${codigo}`, [codigo])).toEqual(['un código de aparato']);
    expect(aparatosYPinesEnClaro(`el aparato ${codigo.replace('-', '')}`, [codigo])).toEqual(['un código de aparato']);
    expect(aparatosYPinesEnClaro(`PIN: ${1000 + 234}`, [])).toEqual(['un PIN']);
    expect(aparatosYPinesEnClaro('entrar como Chema con su PIN', [codigo])).toEqual([]);
  });
});

/** Una pantalla de mentira en la que axe «encuentra» lo que se le diga. */
function revisorCon({ textos = 12 } = {}) {
  const vigia = crearVigia({ carpetaDeCapturas: '/sin-usar', decir: () => {} });
  const revisor = crearRevisor({ vigia });
  const t = telefono();
  const mirar = (pantalla: string, ...violaciones: [string, string, number][]) =>
    revisor.revisar(
      {
        ...t.pagina,
        waitForFunction: () => Promise.resolve(),
        evaluate: (que: unknown) =>
          Promise.resolve(String(que).includes('axe.run') && typeof que === 'function' ? { textos, violaciones: violaciones.map(([regla, impacto, nodos]) => ({ regla, impacto, nodos, ejemplo: 'p' })) } : true),
      },
      pantalla,
      'Beto',
    );
  return { revisor, mirar, t };
}

describe('la accesibilidad de cada pantalla', () => {
  // La lista real está vacía desde T-4.69: la regla se prueba con dos líneas de muestra que se quitan al terminar.
  const conocido = { regla: 'color-contrast', pantalla: 'panel: menú', hasta: 4, motivo: 'una muestra' };
  const otro = { regla: 'label-content-name-mismatch', pantalla: 'panel: menú', hasta: 2, motivo: 'otra muestra' };
  const lista: (typeof conocido)[] = CONOCIDOS;
  beforeEach(() => void lista.push(conocido, otro));
  afterEach(() => void lista.splice(lista.indexOf(conocido), 2));

  // @ac AC-46.4
  it('lo grave es serious y critical; lo demás no cuenta', async () => {
    const { revisor, mirar } = revisorCon();
    await mirar('comensal: platillo', ['region', 'moderate', 4], ['image-alt', 'critical', 1], ['label', 'serious', 2], ['tabindex', 'minor', 1]);
    expect(revisor.graves).toEqual([expect.stringContaining('image-alt [critical] en 1'), expect.stringContaining('label [serious] en 2')]);
    expect(revisor.conocidos).toEqual([]);
  });

  // @ac AC-46.4
  it('lo conocido vale sólo en su regla, su pantalla y hasta su tope', async () => {
    const enElTope = revisorCon();
    await enElTope.mirar(conocido.pantalla, [conocido.regla, 'serious', conocido.hasta]);
    expect(enElTope.revisor.graves).toEqual([]);
    expect(enElTope.revisor.conocidos).toEqual([expect.stringContaining(`conocido: ${conocido.motivo}`)]);

    const deMas = revisorCon();
    await deMas.mirar(conocido.pantalla, [conocido.regla, 'serious', conocido.hasta + 1]);
    expect(deMas.revisor.graves).toHaveLength(1);
    expect(deMas.revisor.conocidos).toEqual([]);
    expect(deMas.t.fotos).toHaveLength(1);

    const otraPantalla = revisorCon();
    await otraPantalla.mirar('comensal: platillo', [conocido.regla, 'serious', 1]);
    expect(otraPantalla.revisor.graves).toHaveLength(1);
  });

  // @ac AC-46.4
  it('lo conocido que ya salió en menos elementos pide bajar su tope, sólo en las pantallas visitadas', async () => {
    const { revisor, mirar } = revisorCon();
    expect(revisor.arreglados()).toEqual([]);
    await mirar(conocido.pantalla, [conocido.regla, 'serious', conocido.hasta - 1]);
    const deLaPantalla = CONOCIDOS.filter((c) => c.pantalla === conocido.pantalla);
    const bajar = revisor.arreglados();
    expect(bajar).toHaveLength(deLaPantalla.length);
    expect(bajar).toContainEqual(expect.stringContaining(`ya se arregló, baja el tope a ${conocido.hasta - 1}`));
    // La otra regla de esa pantalla ya no sale: se borra su línea.
    expect(bajar).toContainEqual(expect.stringContaining('borra su línea'));

    const igual = revisorCon();
    await igual.mirar(conocido.pantalla, ...deLaPantalla.map((c): [string, string, number] => [c.regla, 'serious', c.hasta]));
    expect(igual.revisor.arreglados()).toEqual([]);
  });

  // @ac AC-46.4
  it('cada pantalla se mira una vez y queda anotada', async () => {
    const { revisor, mirar } = revisorCon();
    await mirar('comensal: platillo');
    await mirar('comensal: platillo', ['label', 'serious', 1]);
    expect(revisor.pantallas()).toEqual(['comensal: platillo']);
    expect(revisor.graves).toEqual([]);
  });

  // @ac AC-46.4
  it('una pantalla en la que axe no miró ningún texto no cuenta como buena', async () => {
    const { revisor, mirar, t } = revisorCon({ textos: 0 });
    await mirar('comensal: mi mesa');
    expect(revisor.graves).toEqual([expect.stringMatching(/comensal: mi mesa.*no revisó el contraste de ningún texto/)]);
    expect(t.fotos).toHaveLength(1);
    expect(revisor.textos()).toEqual([['comensal: mi mesa', 0]]);
  });
});

describe('dónde se guarda', () => {
  // @ac AC-46.10
  it('una carpeta de salida con algo dentro, o que es un archivo, se niega antes de empezar', () => {
    const carpeta = mkdtempSync(join(tmpdir(), 'noche-prueba-'));
    try {
      expect(salidaOcupada(carpeta)).toBeNull();
      expect(salidaOcupada(join(carpeta, 'no-existe'))).toBeNull();
      writeFileSync(join(carpeta, 'algo'), 'x');
      expect(salidaOcupada(carpeta)).toMatch(/ya tiene algo dentro/);
      expect(salidaOcupada(join(carpeta, 'algo'))).toMatch(/no es una carpeta/);
    } finally {
      rmSync(carpeta, { recursive: true, force: true });
    }
  });
});
