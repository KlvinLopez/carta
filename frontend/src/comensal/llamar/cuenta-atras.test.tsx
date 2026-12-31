/**
 * La cuenta atrás de la llamada es de toda la mesa (T-4.151, AC-50.15): sale de `llamada_en` y de la hora del servidor, una sola
 * vez por cada llamada, y con ella se aclara la duda de una llamada cuya respuesta se perdió.
 */
import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import { faltaDeLaLlamada } from '../orden/espera';
import { abrirMiOrden, avanzar, CONFIRMAR, diferido, montarMesa } from '../orden/utilesPrueba';
import { abrirCampana, llamarAlMesero } from '../mesa/utilesPrueba';

const RUTA = `/m/${CODIGO_SEMILLA}/menu`;
type Mesa = Awaited<ReturnType<typeof montarMesa>>;

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

/** La mesa trae una llamada de hace `ms` (según el reloj del servidor). */
const llamaronHace = (m: Mesa, ms: number) => m.entrada.fijarLlamada(new Date(m.entrada.horaDelServidor() - ms).toISOString());
/** La cifra que se ve en la hoja, sin lo que oye el lector. */
const cuentaEn = (hoja: HTMLElement) => hoja.querySelector('[data-cuenta]')?.textContent ?? null;
/** «2:00» de hace un instante: mientras se abre la hoja pasa algún segundo. */
const DOS_MINUTOS = /^Otra llamada en (2:00|1:5[789])$/;
const segundosEn = (hoja: HTMLElement) => {
  const [m, s] = /(\d+):(\d\d)$/.exec(cuentaEn(hoja)!)!.slice(1).map(Number);
  return m! * 60 + s!;
};
const llamar = (hoja: HTMLElement) => within(hoja).queryByRole('button', { name: 'Llamar al mesero' });
const claves = (m: Mesa) => m.orden.llamadas.filter((l) => l.metodo === 'llamarMesero').map((l) => l.argumentos[0]);
/** Otra lectura de la mesa sin que cambie la llamada. */
const otraLectura = async (m: Mesa) => {
  m.entrada.sentarOtro();
  await avanzar(400);
};

describe('toda la mesa ve que el mesero ya está avisado', () => {
  // @ac AC-50.15
  it('quien no llamó lee cuánto falta', async () => {
    const m = await montarMesa(RUTA);
    llamaronHace(m, 60_000);
    await avanzar(400);
    const hoja = await abrirCampana(m.u);
    expect(cuentaEn(hoja)).toMatch(DOS_MINUTOS);
    expect(within(hoja).getByRole('button', { name: 'Mesero avisado. Otra llamada en 2 minutos.' })).toBeDisabled();
    expect(llamar(hoja)).toBeNull();
    expect(screen.getByRole('button', { name: 'Pedir algo al mesero. Ya está avisado' })).toBeInTheDocument();
  });

  // @ac AC-50.15
  it.each([
    ['adelantado', 600_000],
    ['atrasado', -600_000],
  ])('con el reloj del teléfono %s la cuenta sale de la hora del servidor', async (_como, desfase) => {
    const m = await montarMesa(RUTA, { entrada: { desfaseDelServidorMs: desfase } });
    llamaronHace(m, 60_000);
    await avanzar(400);
    expect(cuentaEn(await abrirCampana(m.u))).toMatch(DOS_MINUTOS);
  });

  // @ac AC-50.15
  it('nunca pasa de 3 minutos, aunque el reloj del servidor diga que la llamada es de más adelante', async () => {
    const m = await montarMesa(RUTA);
    llamaronHace(m, -60_000);
    await avanzar(400);
    expect(cuentaEn(await abrirCampana(m.u))).toBe('Otra llamada en 3:00');
  });

  // @ac AC-50.15
  it('se cuenta una vez por llamada: otra lectura con otra hora del servidor no hace brincar la cifra', async () => {
    const m = await montarMesa(RUTA);
    llamaronHace(m, 60_000);
    await avanzar(400);
    const hoja = await abrirCampana(m.u);
    const antes = segundosEn(hoja);
    // Con el servidor 40 s «más atrás», recalcular daría una espera 40 s más larga (más que la tolerancia de 20 s).
    m.entrada.fijarDesfase(-40_000);
    await otraLectura(m);
    expect(Math.abs(antes - segundosEn(hoja))).toBeLessThanOrEqual(2);
  });

  // @ac AC-50.15
  it('una llamada de hace más de 3 minutos no apaga el botón', async () => {
    const m = await montarMesa(RUTA);
    llamaronHace(m, 181_000);
    await avanzar(400);
    expect(llamar(await abrirCampana(m.u))).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Pedir algo al mesero' })).toBeInTheDocument();
  });

  // @ac AC-50.15
  it('a los 3 minutos se apaga sola, sin preguntar nada', async () => {
    const m = await montarMesa(RUTA);
    llamaronHace(m, 170_000);
    await avanzar(400);
    const hoja = await abrirCampana(m.u);
    expect(llamar(hoja)).toBeNull();
    const lecturas = m.entrada.llamadas.filter((l) => l.metodo === 'estado').length;
    await avanzar(11_000);
    expect(llamar(hoja)).toBeEnabled();
    expect(m.entrada.llamadas.filter((l) => l.metodo === 'estado')).toHaveLength(lecturas);
  });

  // @ac AC-50.15
  it('la cuenta de quien llamó es la misma: lo que la mesa trae de su llamada no la reinicia ni la hace brincar', async () => {
    const m = await montarMesa(RUTA);
    const hoja = await llamarAlMesero(m.u);
    await avanzar(30_000);
    m.entrada.fijarDesfase(-4_000);
    await otraLectura(m);
    expect(cuentaEn(hoja)).toMatch(/^Otra llamada en 2:(29|30)$/);
  });

  // @ac AC-50.15
  it('un reintento que resultó ser la primera llamada corre sus 3 minutos desde ahí, no desde el primer toque', async () => {
    const m = await montarMesa(RUTA);
    m.orden.fallarUnaVez('llamarMesero', errorSimulado(0, 'SIN_RED', 'x')); // éste no llegó
    const hoja = await llamarAlMesero(m.u);
    await avanzar(100_000);
    await m.u.click(llamar(hoja)!);
    expect(claves(m)[1]).toBe(claves(m)[0]);
    await within(hoja).findByRole('button', { name: /^Mesero avisado/ });
    await avanzar(400);
    expect(cuentaEn(hoja)).toMatch(/^Otra llamada en (3:00|2:59)$/);
  });

  // @ac AC-50.15
  it('sin el dato (una API de antes) no se apaga la espera de quien acaba de llamar', async () => {
    const m = await montarMesa(RUTA);
    const hoja = await llamarAlMesero(m.u);
    m.entrada.fijarLlamada(null);
    await avanzar(400);
    expect(cuentaEn(hoja)).toMatch(/^Otra llamada en (3:00|2:59)$/);
  });
});

describe('«No sabemos si…» se aclara cuando la mesa enseña la llamada (T-4.142)', () => {
  const sinRed = () => errorSimulado(0, 'SIN_RED', 'x');

  // @ac AC-50.15
  it('respuesta perdida: la mesa trae la llamada y sale «Mesero avisado», sin aviso de duda', async () => {
    const m = await montarMesa(RUTA);
    m.orden.perderRespuesta('llamarMesero', sinRed());
    const hoja = await llamarAlMesero(m.u);
    await within(hoja).findByRole('button', { name: /^Mesero avisado/ });
    expect(within(hoja).queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/tu mesero recibió el aviso/)).toBeNull();
  });

  // @ac AC-50.15
  it('si la mesa lo enseñó antes de que se perdiera la respuesta, la duda no llega a verse', async () => {
    const m = await montarMesa(RUTA);
    const respuesta = diferido<never>();
    m.orden.servicio.llamarMesero = () => {
      m.entrada.fijarLlamada();
      return respuesta.promesa;
    };
    const hoja = await llamarAlMesero(m.u);
    await avanzar(400);
    respuesta.rechazar(sinRed());
    await avanzar(400);
    expect(within(hoja).queryByRole('alert')).toBeNull();
    expect(cuentaEn(hoja)).toMatch(/^Otra llamada en (3:00|2:59)$/);
  });

  // @ac AC-50.15
  it('aclarada la duda, la clave se suelta: pasada la espera, otro toque es otra llamada', async () => {
    const m = await montarMesa(RUTA);
    m.orden.fallarUnaVez('llamarMesero', sinRed());
    const hoja = await llamarAlMesero(m.u);
    // Otra persona había llamado hace 100 s y este teléfono no lo sabía: la espera acaba antes de que la clave caduque sola.
    llamaronHace(m, 100_000);
    await avanzar(400);
    expect(within(hoja).queryByRole('alert')).toBeNull();
    await avanzar(81_000);
    expect(within(hoja).queryByRole('alert')).toBeNull(); // acabada esa espera, la duda no vuelve
    await m.u.click(llamar(hoja)!);
    expect(claves(m)).toHaveLength(2);
    expect(claves(m)[1]).not.toBe(claves(m)[0]);
  });

  // @ac AC-50.15
  it('no la aclara la misma que se veía al tocar: no dice si este aviso llegó', async () => {
    const m = await montarMesa(RUTA, { orden: { alLlamar: () => undefined } });
    llamaronHace(m, 10_000);
    await avanzar(400);
    // El reloj del teléfono salta 200 s: su cuenta se acaba y el botón vuelve, pero para el servidor la llamada sigue viva.
    vi.setSystemTime(Date.now() + 200_000);
    m.entrada.fijarDesfase(-200_000);
    await otraLectura(m);
    await avanzar(1_000);
    m.orden.perderRespuesta('llamarMesero', sinRed());
    const hoja = await llamarAlMesero(m.u);
    await otraLectura(m);
    expect(await within(hoja).findByRole('alert')).toHaveTextContent('no sabemos si tu mesero recibió el aviso');
    expect(llamar(hoja)).toBeEnabled();
  });

  // @ac AC-50.15
  it('no la aclara una de antes, que ya venció', async () => {
    const m = await montarMesa(RUTA, { orden: { alLlamar: () => undefined } });
    m.orden.perderRespuesta('llamarMesero', sinRed());
    const hoja = await llamarAlMesero(m.u);
    llamaronHace(m, 240_000);
    await otraLectura(m);
    expect(await within(hoja).findByRole('alert')).toHaveTextContent('no sabemos si tu mesero recibió el aviso');
    expect(llamar(hoja)).toBeEnabled();
  });
});

describe('la cifra que se ve no sube (T-4.151)', () => {
  // @ac AC-50.15
  it('con la respuesta 3 s tarde en las dos peticiones, la mesa no la alarga', async () => {
    const m = await montarMesa(RUTA);
    const soltar = m.orden.retener('llamarMesero');
    const hoja = await llamarAlMesero(m.u);
    await avanzar(3_000); // la ida: el servidor la apunta 3 s después del toque
    const soltarEstado = m.entrada.retener('estado');
    soltar();
    await avanzar(400);
    const vistas = [segundosEn(hoja)];
    await avanzar(3_000); // y la mesa que la trae también llega 3 s tarde
    soltarEstado();
    for (let i = 0; i < 10; i += 1) {
      await avanzar(100);
      vistas.push(segundosEn(hoja));
    }
    expect(vistas).toEqual([...vistas].sort((a, b) => b - a));
    expect(vistas[0]).toBeLessThanOrEqual(177);
  });

  // @ac AC-50.15
  it.each([
    ['17 s después es la misma llamada: no brinca', 17, [149, 150]],
    ['23 s después es otra: se alarga', 23, [172, 173]],
  ])('una que acaba %s', async (_caso, segundos, esperado) => {
    const m = await montarMesa(RUTA, { orden: { alLlamar: () => undefined } });
    const hoja = await llamarAlMesero(m.u);
    await within(hoja).findByRole('button', { name: /^Mesero avisado/ });
    await avanzar(30_000); // quedan 150 s
    llamaronHace(m, (30 - segundos) * 1000);
    await avanzar(400);
    expect(esperado).toContain(segundosEn(hoja));
  });

  // @ac AC-50.15
  it('una llamada nueva que llega justo al acabar la anterior se cuenta', async () => {
    const m = await montarMesa(RUTA);
    llamaronHace(m, 170_000);
    await avanzar(400);
    const hoja = await abrirCampana(m.u);
    // La de antes ya venció y todavía no se ha repintado: la nueva llega en ese mismo pintado.
    vi.setSystemTime(Date.now() + 20_000);
    m.entrada.fijarLlamada();
    await avanzar(1_500);
    expect(llamar(hoja)).toBeNull();
    expect(segundosEn(hoja)).toBeGreaterThan(170);
  });

  // @ac AC-50.15
  it('llamó antes de que se leyera la mesa y la respuesta se perdió: la llamada vigente aclara la duda', async () => {
    let soltar!: () => void;
    const m = await montarMesa(RUTA, { preparar: ({ entrada }) => (soltar = entrada.retener('estado')) });
    m.orden.perderRespuesta('llamarMesero', errorSimulado(0, 'SIN_RED', 'x'));
    const hoja = await llamarAlMesero(m.u);
    expect(await within(hoja).findByRole('alert')).toHaveTextContent('no sabemos si tu mesero recibió el aviso');
    llamaronHace(m, 100_000); // alguien más había llamado: su espera acaba antes de que la duda caduque sola
    soltar();
    await avanzar(1_000);
    await within(hoja).findByRole('button', { name: /^Mesero avisado/ });
    await avanzar(81_000); // sin la cuenta atrás que lo tape, el aviso no vuelve
    expect(llamar(hoja)).toBeEnabled();
    expect(within(hoja).queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/tu mesero recibió el aviso/)).toBeNull();
  });
});

describe('el renglón mientras dura la espera', () => {
  // @ac AC-50.15
  it('dice «Mesero avisado» y debajo cuánto falta, y sigue midiendo lo de llamar', async () => {
    const m = await montarMesa(RUTA);
    const hoja = await llamarAlMesero(m.u);
    const renglon = await within(hoja).findByRole('button', { name: 'Mesero avisado. Otra llamada en 3 minutos.' });
    expect(within(renglon).getByText('Mesero avisado')).not.toHaveTextContent('Otra llamada');
    expect(cuentaEn(hoja)).toMatch(/^Otra llamada en (3:00|2:59)$/);
    const medidas = [...renglon.querySelectorAll<HTMLElement>('[data-medida]')].map((n) => n.dataset.medida);
    expect(medidas).toEqual(['Llamar al mesero', 'Suena en el teléfono del personal']);
  });
});

describe('la duda aclarada tampoco queda en «Mi mesa»', () => {
  // @ac AC-50.15
  it('respuesta perdida y la llamada a la vista: ni la página ni la hoja dicen que no se sabe', async () => {
    const m = await montarMesa(RUTA);
    m.orden.perderRespuesta('llamarMesero', errorSimulado(0, 'SIN_RED', 'x'));
    await llamarAlMesero(m.u);
    await avanzar(400);
    await m.u.keyboard('{Escape}');
    const pagina = await abrirMiOrden(m.u);
    expect(within(pagina).queryByText(/tu mesero recibió el aviso/)).toBeNull();
    expect(screen.queryByText(/tu mesero recibió el aviso/)).toBeNull();
  });

  // @ac AC-50.15
  it('si la mesa lo enseñó antes de que se perdiera la respuesta, «Mi mesa» tampoco la enseña', async () => {
    const m = await montarMesa(RUTA);
    const respuesta = diferido<never>();
    m.orden.servicio.llamarMesero = () => {
      m.entrada.fijarLlamada();
      return respuesta.promesa;
    };
    await llamarAlMesero(m.u);
    await avanzar(400);
    respuesta.rechazar(errorSimulado(0, 'SIN_RED', 'x'));
    await avanzar(400);
    await m.u.keyboard('{Escape}');
    const pagina = await abrirMiOrden(m.u);
    expect(within(pagina).queryByText(/tu mesero recibió el aviso/)).toBeNull();
  });
});

describe('lo que se cuenta y con qué', () => {
  // @ac AC-50.15
  it('sin hora del servidor o sin llamada no falta nada, y lo que falta queda entre 0 y 3 minutos', () => {
    const ahora = Date.now();
    expect(faltaDeLaLlamada(new Date(ahora).toISOString(), null)).toBe(0);
    expect(faltaDeLaLlamada(new Date(ahora).toISOString(), undefined)).toBe(0);
    expect(faltaDeLaLlamada(null, 0)).toBe(0);
    expect(faltaDeLaLlamada(new Date(ahora - 600_000).toISOString(), 0)).toBe(0);
    expect(faltaDeLaLlamada(new Date(ahora + 600_000).toISOString(), 0)).toBe(180_000);
  });

  // @ac AC-50.15
  it('la cuenta de mi llamada sobrevive a recargar, aunque la mesa no la enseñe', async () => {
    const m = await montarMesa(RUTA, { orden: { alLlamar: () => undefined } });
    await llamarAlMesero(m.u);
    await avanzar(400);
    const claves = Object.keys(window.sessionStorage).filter((k) => k.startsWith('carta:llamada:'));
    expect(claves).toHaveLength(1);
    expect(Number(window.sessionStorage.getItem(claves[0]!)) - Date.now()).toBeGreaterThan(170_000);
    m.vista.unmount();
    const otra = await montarMesa(RUTA, { sims: { entrada: m.entrada, orden: m.orden, cuenta: m.cuenta } });
    const hoja = await abrirCampana(otra.u);
    expect(cuentaEn(hoja)).toMatch(/^Otra llamada en (3:00|2:5\d)$/);
  });

  // @ac AC-50.15
  it('una respuesta sin hora del servidor no cuenta con el reloj del teléfono', async () => {
    const m = await montarMesa(RUTA, {
      preparar: ({ entrada }) => {
        const leer = entrada.servicio.estado.bind(entrada.servicio);
        entrada.servicio.estado = async (...a) => {
          const r = await leer(...a);
          return r.sinCambios ? r : { ...r, fecha: null };
        };
      },
    });
    m.entrada.fijarLlamada();
    await avanzar(400);
    const hoja = await abrirCampana(m.u);
    expect(within(hoja).getByRole('button', { name: 'Llamar al mesero' })).toBeEnabled();
  });

  // @ac AC-50.28
  it('llamó otra persona: arriba ya está avisado y abajo sigue «Confirmar»', async () => {
    const m = await montarMesa(RUTA);
    await m.orden.servicio.agregar(PLATILLO_A, 1, null);
    await act(async () => m.entrada.fijarMiOrden(m.orden.orden()));
    const pagina = await abrirMiOrden(m.u);
    await act(async () => m.entrada.fijarLlamada());
    await avanzar(400);
    expect(within(pagina).getByText(/^Mesero avisado\. Otra llamada en/)).toBeInTheDocument();
    expect(within(pagina).getByRole('button', { name: CONFIRMAR })).toBeEnabled();
  });
});

describe('el círculo de la campana y la cuenta vencida', () => {
  // @ac AC-50.15
  it('el círculo de color es el de llamar: con la espera corriendo queda tenue', async () => {
    const m = await montarMesa(RUTA);
    const hoja = await abrirCampana(m.u);
    expect(llamar(hoja)).toHaveClass('principal');
    await m.u.click(llamar(hoja)!);
    expect(await within(hoja).findByRole('button', { name: /^Mesero avisado/ })).not.toHaveClass('principal');
  });

  // @ac AC-50.15
  it('vencida la de antes y aún sin repintar, una a la que le quedan segundos se cuenta', async () => {
    const m = await montarMesa(RUTA);
    llamaronHace(m, 170_000);
    await avanzar(400);
    const hoja = await abrirCampana(m.u);
    vi.setSystemTime(Date.now() + 12_000);
    llamaronHace(m, 172_000);
    await avanzar(1_500);
    expect(llamar(hoja)).toBeNull();
    expect(segundosEn(hoja)).toBeLessThanOrEqual(8);
  });
});
