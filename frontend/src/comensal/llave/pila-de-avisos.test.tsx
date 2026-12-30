// T-4.156: los avisos de la mesa van debajo de la salida de la pantalla y no reciben un toque recién puestos. jsdom no coloca
// nada: las medidas se fingen aquí y quién recibe de verdad el toque se prueba en el navegador (`verificar-pwa.mjs`).
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AvisoYaPasoEnElMenu } from '../cuenta/CuentasEnLaMesa';
import type { ControladorTomar } from '../cuenta/useTomarCuenta';
import { AvisoCambioDeMesa } from '../entrada/CambioDeMesa';
import type { SesionEstado } from '../entrada/servicio';
import { AvisoNoSubieron } from './AvisoNoSubieron';
import { AvisosDeLaMesa } from './AvisosDeLaMesa';
import { BAJO_LA_SALIDA, ESPERA_DEL_AVISO_MS, PilaDeAvisos } from './PilaDeAvisos';

/** Dónde está cada cosa en su pantalla: `data-y` desde quien la contiene y `data-alto`. */
beforeEach(() => {
  vi.useFakeTimers();
  const medida = (atributo: string) => ({ configurable: true, get(this: HTMLElement) { return Number(this.getAttribute(atributo) ?? 0); } });
  Object.defineProperty(HTMLElement.prototype, 'offsetTop', medida('data-y'));
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', medida('data-alto'));
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
    configurable: true,
    get(this: HTMLElement) {
      return this.parentElement;
    },
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const nombre of ['offsetTop', 'offsetHeight', 'offsetParent']) Reflect.deleteProperty(HTMLElement.prototype, nombre);
  document.documentElement.style.removeProperty(BAJO_LA_SALIDA);
});

const debajoDe = () => document.documentElement.style.getPropertyValue(BAJO_LA_SALIDA);
const pasan = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
/** Un toque con el dedo (`detail` 1) o con el teclado (`detail` 0). */
const tocar = (nombre: string, detail = 1) => fireEvent.click(screen.getByRole('button', { name: nombre }), { detail });

function Pantalla({ y, alto = 44, detalle, desde = 0 }: { y?: number; alto?: number; detalle?: number; desde?: number }) {
  return (
    <>
      {y !== undefined && (
        <main data-y={desde}>
          <header data-y="32">
            <button type="button" data-salida data-y={y} data-alto={alto}>
              Mi mesa
            </button>
          </header>
        </main>
      )}
      {detalle !== undefined && (
        <main data-y="0">
          <button type="button" data-salida data-y={detalle} data-alto="44">
            Menú
          </button>
        </main>
      )}
    </>
  );
}

function Avisos({ alTocar, cuantos = 1 }: { alTocar: (n: number) => void; cuantos?: number }) {
  return (
    <PilaDeAvisos>
      {Array.from({ length: cuantos }, (_, i) => (
        <div key={i}>
          <button type="button" onClick={() => alTocar(i)}>{`Está bien ${i}`}</button>
        </div>
      ))}
    </PilaDeAvisos>
  );
}

describe('dónde van los avisos de la mesa (AC-42.15)', () => {
  // @ac AC-42.15
  it('debajo de la salida de la pantalla, contando dónde está quien la contiene', () => {
    render(
      <>
        <Pantalla y={6} />
        <Avisos alTocar={() => undefined} />
      </>,
    );
    expect(debajoDe()).toBe('82px'); // 32 del encabezado + 6 + 44 de alto
  });

  // @ac AC-42.15
  it('se cuenta desde el borde de su pantalla, aunque la pantalla no empiece arriba del todo', () => {
    render(
      <>
        <Pantalla y={6} desde={100} />
        <Avisos alTocar={() => undefined} />
      </>,
    );
    expect(debajoDe()).toBe('82px');
  });

  // @ac AC-42.15
  it('al pasar, ya puesto, a una pantalla sin salida vuelve arriba', () => {
    const { rerender } = render(
      <>
        <Pantalla y={6} />
        <Avisos alTocar={() => undefined} />
      </>,
    );
    expect(debajoDe()).toBe('82px');
    rerender(
      <>
        <main data-y="0">Sin salida</main>
        <Avisos alTocar={() => undefined} />
      </>,
    );
    expect(debajoDe()).toBe('');
  });

  // @ac AC-42.15
  it('al quitarse deja de mirar la pantalla y la ventana', async () => {
    // Cuántos observadores siguen puestos.
    const puestos = new Set<object>();
    class Mutaciones extends MutationObserver {
      override observe(en: Node, que?: MutationObserverInit) {
        puestos.add(this);
        super.observe(en, que);
      }
      override disconnect() {
        puestos.delete(this);
        super.disconnect();
      }
    }
    class Tamano {
      observe() {
        puestos.add(this);
      }
      disconnect() {
        puestos.delete(this);
      }
    }
    vi.stubGlobal('MutationObserver', Mutaciones);
    vi.stubGlobal('ResizeObserver', Tamano);
    const { rerender } = render(
      <>
        <Pantalla y={6} />
        <Avisos alTocar={() => undefined} />
      </>,
    );
    const salida = screen.getByRole('button', { name: 'Mi mesa' });
    expect(puestos.size).toBe(3);
    // Sólo cambia una medida: se entera al cambiar la ventana.
    salida.setAttribute('data-y', '70');
    fireEvent.resize(window);
    expect(debajoDe()).toBe('146px');
    rerender(
      <>
        <Pantalla y={70} />
      </>,
    );
    expect(puestos.size).toBe(0);
    salida.setAttribute('data-y', '6');
    fireEvent.resize(window);
    await pasan(0);
    expect(debajoDe()).toBe('146px');
  });

  // @ac AC-42.15
  it('con el detalle encima del menú manda la flecha, la última del documento', () => {
    render(
      <>
        <Pantalla y={6} detalle={32} />
        <Avisos alTocar={() => undefined} />
      </>,
    );
    expect(debajoDe()).toBe('76px');
  });

  // @ac AC-42.15
  it('sin salida en la pantalla van arriba del todo', () => {
    render(
      <>
        <Pantalla />
        <Avisos alTocar={() => undefined} />
      </>,
    );
    expect(debajoDe()).toBe('');
  });

  // @ac AC-42.15
  it('la salida del menú que quedó debajo no cuenta: manda la pantalla de encima, tenga salida o no', () => {
    render(
      <>
        <Pantalla y={6} />
        {/* Un detalle sin salida arriba, como el que no pudo cargar. */}
        <main data-y="0">
          <button type="button">Volver al menú</button>
        </main>
        <Avisos alTocar={() => undefined} />
      </>,
    );
    expect(debajoDe()).toBe('');
  });

  // @ac AC-42.15
  it('se recoloca cuando cambia la pantalla sin que el aviso se vuelva a pintar', async () => {
    let poner!: (y: number) => void;
    function Sola() {
      const [y, setY] = useState(6);
      poner = setY;
      return <Pantalla y={y} />;
    }
    render(
      <>
        <Sola />
        <Avisos alTocar={() => undefined} />
      </>,
    );
    // El encabezado se parte en dos renglones: sólo cambia la pantalla, y algo en ella aparece.
    act(() => poner(70));
    await act(async () => void document.body.appendChild(document.createElement('div')));
    expect(debajoDe()).toBe('146px');
  });
});

describe('un aviso recién puesto no recibe toques (AC-42.15)', () => {
  // @ac AC-42.15
  it('el toque que llega de golpe no hace nada; pasado el plazo, sí', async () => {
    const tocado = vi.fn();
    render(<Avisos alTocar={tocado} />);
    tocar('Está bien 0');
    expect(tocado).not.toHaveBeenCalled();
    // El plazo va escrito: comparado con la constante, acortarlo no ponía nada en rojo.
    await pasan(599);
    tocar('Está bien 0');
    expect(tocado).not.toHaveBeenCalled();
    await pasan(1);
    tocar('Está bien 0');
    expect(tocado).toHaveBeenCalledTimes(1);
  });

  // @ac AC-42.15
  it('con el teclado o un lector no se apunta a un sitio: pasa al momento', () => {
    const tocado = vi.fn();
    render(<Avisos alTocar={tocado} />);
    tocar('Está bien 0', 0);
    expect(tocado).toHaveBeenCalledTimes(1);
  });

  // @ac AC-42.15
  it('otra tarjeta que aparece vuelve a detener los toques', async () => {
    const tocado = vi.fn();
    const { rerender } = render(<Avisos alTocar={tocado} />);
    await pasan(ESPERA_DEL_AVISO_MS);
    rerender(<Avisos alTocar={tocado} cuantos={2} />);
    await pasan(0);
    tocar('Está bien 0');
    expect(tocado).not.toHaveBeenCalled();
    await pasan(ESPERA_DEL_AVISO_MS);
    tocar('Está bien 0');
    expect(tocado).toHaveBeenCalledWith(0);
  });

  // @ac AC-42.15
  it('la que sube al quitar la de encima tampoco: un doble toque no se lleva dos', async () => {
    const tocado = vi.fn();
    function Dos() {
      const [quitadas, setQuitadas] = useState<number[]>([]);
      const quitar = (n: number) => {
        tocado(n);
        setQuitadas((q) => [...q, n]);
      };
      return (
        <PilaDeAvisos>
          {[0, 1]
            .filter((n) => !quitadas.includes(n))
            .map((n) => (
              <div key={n}>
                <button type="button" onClick={() => quitar(n)}>{`Está bien ${n}`}</button>
              </div>
            ))}
        </PilaDeAvisos>
      );
    }
    render(<Dos />);
    await pasan(ESPERA_DEL_AVISO_MS);
    tocar('Está bien 0');
    await pasan(0);
    tocar('Está bien 1');
    expect(tocado.mock.calls).toEqual([[0]]);
    await pasan(ESPERA_DEL_AVISO_MS);
    tocar('Está bien 1');
    expect(tocado.mock.calls).toEqual([[0], [1]]);
  });

  // @ac AC-42.15
  it('y la pila que cambia de sitio bajo el dedo, también', async () => {
    const tocado = vi.fn();
    const { rerender } = render(
      <>
        <Pantalla y={6} />
        <Avisos alTocar={tocado} />
      </>,
    );
    await pasan(ESPERA_DEL_AVISO_MS);
    rerender(
      <>
        <Pantalla y={6} detalle={90} />
        <Avisos alTocar={tocado} />
      </>,
    );
    tocar('Está bien 0');
    expect(tocado).not.toHaveBeenCalled();
    await pasan(ESPERA_DEL_AVISO_MS);
    tocar('Está bien 0');
    expect(tocado).toHaveBeenCalledTimes(1);
  });
});

describe('el hueco que deja un aviso tampoco recibe el segundo toque (AC-42.15)', () => {
  // La pila va de la salida para abajo y mide lo de sus tarjetas, 100 cada una.
  beforeEach(() => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const arriba = Number.parseFloat(debajoDe()) || 0;
      return DOMRect.fromRect({ x: 0, y: arriba, width: 390, height: this.querySelectorAll('[data-tarjeta]').length * 100 });
    });
  });
  afterEach(() => void vi.restoreAllMocks());

  /** Dos avisos (o los que diga), el botón que paga donde acaba el último, y «Agregar» al pie. «Está bien» quita el suyo. */
  function montarSobrePagar(cuantos: number, y = 6) {
    const [pagado, agregado, salido] = [vi.fn(), vi.fn(), vi.fn()];
    let quedan!: (n: number) => void;
    function Todo({ salida = y }: { salida?: number }) {
      const [n, setN] = useState(cuantos);
      quedan = setN;
      return (
        <>
          <main data-y="0">
            <button type="button" data-salida data-y={salida} data-alto="44" onClick={salido}>
              Menú
            </button>
            <button type="button" onClick={pagado}>
              Yo pago la de Ana
            </button>
            <button type="button" onClick={agregado}>
              Agregar
            </button>
          </main>
          {n > 0 && (
            <PilaDeAvisos>
              {Array.from({ length: n }, (_, i) => (
                <button key={i} type="button" data-tarjeta onClick={() => setN((m) => m - 1)}>{`Está bien ${i}`}</button>
              ))}
            </PilaDeAvisos>
          )}
        </>
      );
    }
    const vista = render(<Todo />);
    return { pagado, agregado, salido, quedan: (n: number) => act(() => quedan(n)), mover: (salida: number) => vista.rerender(<Todo salida={salida} />) };
  }
  const enElPunto = (nombre: string, clientY: number, detail = 1) => fireEvent.click(screen.getByRole('button', { name: nombre }), { detail, clientX: 200, clientY });
  const pagarEn = (clientY: number, detail = 1) => enElPunto('Yo pago la de Ana', clientY, detail);

  // @ac AC-42.15
  it.each([
    ['la última, y la pila se va con ella', 1, 100],
    ['una de dos, y la pila se encoge', 2, 200],
  ])('al quitar %s, el botón que paga no atiende ahí hasta 600 ms después', async (_, cuantos, y) => {
    const { pagado } = montarSobrePagar(cuantos);
    await pasan(600);
    enElPunto(`Está bien ${cuantos - 1}`, y);
    await pasan(150);
    pagarEn(y);
    await pasan(449);
    pagarEn(y);
    expect(pagado).not.toHaveBeenCalled();
    await pasan(1);
    pagarEn(y);
    expect(pagado).toHaveBeenCalledTimes(1);
  });

  // @ac AC-42.15
  it('tampoco si se la llevó el servidor: el dedo iba a ella', async () => {
    const { pagado, quedan } = montarSobrePagar(1);
    await pasan(600);
    quedan(0);
    pagarEn(100);
    expect(pagado).not.toHaveBeenCalled();
  });

  // @ac AC-42.15
  it('fuera del hueco todo atiende al momento: quien abre un platillo con un aviso a la vista toca «Agregar», abajo', async () => {
    const { agregado } = montarSobrePagar(1);
    await pasan(600);
    enElPunto('Está bien 0', 100);
    enElPunto('Agregar', 780);
    expect(agregado).toHaveBeenCalledTimes(1);
  });

  // @ac AC-42.15
  it('la salida de la pantalla y el teclado o un lector pasan al momento', async () => {
    const { pagado, salido } = montarSobrePagar(1);
    await pasan(600);
    enElPunto('Está bien 0', 100);
    enElPunto('Menú', 100);
    expect(salido).toHaveBeenCalledTimes(1);
    pagarEn(100, 0);
    expect(pagado).toHaveBeenCalledTimes(1);
  });

  // @ac AC-42.15
  it('si la pila cambia de sitio, lo que estaba debajo de ella tampoco', async () => {
    const { pagado, mover } = montarSobrePagar(1, 6);
    await pasan(600);
    mover(90); // de 50 a 134: lo que destapa va de 50 a 134
    pagarEn(60);
    expect(pagado).not.toHaveBeenCalled();
    await pasan(600);
    pagarEn(60);
    expect(pagado).toHaveBeenCalledTimes(1);
  });

  // @ac AC-42.15
  it('si el reloj del teléfono retrocede, el hueco no se queda sin atender', async () => {
    const { pagado } = montarSobrePagar(1);
    await pasan(600);
    enElPunto('Está bien 0', 100);
    vi.setSystemTime(Date.now() - 3_600_000);
    pagarEn(100);
    expect(pagado).toHaveBeenCalledTimes(1);
  });
});

/** Yo llegué primero y Beto después: sale «Entró Beto». */
const LLEGADA = Date.parse('2026-12-30T20:00:00Z');
const estadoConBeto = {
  id: 'sesion',
  yo: 'yo',
  miembros: [
    { id: 'yo', alias: 'Ana', unido_en: new Date(LLEGADA).toISOString() },
    { id: 'beto', alias: 'Beto', unido_en: new Date(LLEGADA + 1000).toISOString() },
  ],
  dudas: [],
} as unknown as SesionEstado;

describe('cada aviso de la mesa va en la pila (AC-42.15)', () => {
  const nada = () => undefined;
  /** El aviso, su botón y cómo se sabe que el toque pasó. */
  const casos: [string, string, (toque: () => void) => ReactElement][] = [
    ['«Entró Beto»', 'Está bien', () => <AvisosDeLaMesa estado={estadoConBeto} ahora={() => LLEGADA + 2000} servicio={{ noLoConozco: vi.fn() }} />],
    ['«Ahora estás en la mesa 5»', 'Entendido', (toque) => <AvisoCambioDeMesa frases={['Ahora estás en la mesa 5.']} onEntendido={toque} onSeguir={nada} />],
    ['«La cuenta de Ana sí pasó a la tuya»', 'Entendido', (toque) => <AvisoYaPasoEnElMenu tomar={{ pasadas: [{ miembroId: 'ana', nombre: 'Ana' }], entendido: toque } as unknown as ControladorTomar} />],
    ['«No pudimos subir a tu orden»', 'Entendido', (toque) => <AvisoNoSubieron nombres={['Guacamole']} onCerrar={toque} />],
  ];

  // @ac AC-42.15
  it.each(casos)('%s va debajo de la salida y no recibe el toque que llega de golpe', async (_, boton, aviso) => {
    const toque = vi.fn();
    render(
      <>
        <Pantalla y={6} />
        {aviso(toque)}
      </>,
    );
    expect(debajoDe()).toBe('82px');
    // «Entró» se cierra solo, sin avisar a nadie: que pasó el toque se ve en que ya no está.
    const sigue = () => toque.mock.calls.length === 0 && screen.queryByRole('button', { name: boton }) !== null;
    tocar(boton);
    expect(sigue()).toBe(true);
    await pasan(600);
    tocar(boton);
    expect(sigue()).toBe(false);
  });
});
