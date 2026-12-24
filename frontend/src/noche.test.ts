// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { aparatosYPinesEnClaro, compararCobros, compararPlatillos } from '../scripts/noche-cuenta.mjs';
import { huella, leerArgumentos, planear, type Plan } from '../scripts/noche-plan.mjs';
import { crearVigia, erroresDelRegistro, rutaDe, TAPAR } from '../scripts/noche-vigia.mjs';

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

  // @ac AC-46.2
  it('lo cobrado es lo último que vio cada persona', () => {
    const vistos = new Map([
      ['ana', 12_000],
      ['beto', 9_900],
    ]);
    const cobros = (cobrados: [string, number][], cuentas = 2) => compararCobros({ vistos, cobrados: new Map(cobrados), cuentas });
    expect(cobros([...vistos]).bien).toBe(true);
    expect(cobros([['ana', 12_000], ['beto', 9_901]]).distintos).toEqual([{ persona: 'beto', visto: 9_900, cobrado: 9_901 }]);
    expect(cobros([['ana', 12_000]]).distintos).toEqual([{ persona: 'beto', visto: 9_900, cobrado: null }]);
    expect(cobros([...vistos], 3).bien).toBe(false);
    expect(compararCobros({ vistos: new Map(), cobrados: new Map(), cuentas: 0 }).bien).toBe(false);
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
    consola: (texto: string) => oyentes.get('console')!({ type: () => 'error', text: () => texto, location: () => ({ url: `${BASE}/x.js` }) }),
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
    for (const selector of ['[aria-label*="ifras"]', '[aria-label^="Código "]', '[aria-label*="Código QR"]', 'input']) {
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
