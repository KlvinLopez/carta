import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HojaInferior } from './componentes/HojaInferior';
import { seguirElTeclado } from './teclado';
import { medir, ponerVista, quitarVista, VistaDePrueba } from './vistaDePrueba';

let vista: VistaDePrueba;
beforeEach(() => {
  vi.useFakeTimers();
  vista = ponerVista();
});
afterEach(() => {
  vi.useRealTimers();
  quitarVista();
});

const capa = () => screen.getByRole('dialog').parentElement!;
const contenido = () => screen.getByRole('dialog').lastElementChild as HTMLElement;
const puesto = () => ({
  teclado: capa().dataset.teclado,
  alto: capa().style.getPropertyValue('--alto-visible'),
  abajo: capa().style.getPropertyValue('--tapado-abajo'),
});
const NADA = { teclado: undefined, alto: '', abajo: '' };
const enfocar = (nombre = 'Nota') => act(() => screen.getByRole('textbox', { name: nombre }).focus());
const pasar = () => act(() => void vi.runAllTimers());

function hoja(hijos = <input aria-label="Nota" />) {
  return render(
    <HojaInferior abierta onCerrar={() => undefined} titulo="Mi orden">
      {hijos}
    </HojaInferior>,
  );
}

describe('la hoja se queda sobre el teclado (T-4.104)', () => {
  // @ac AC-42.6
  it('con un campo enfocado y el teclado abierto descansa sobre él; al cerrarlo queda como antes', () => {
    hoja();
    const antes = capa().outerHTML;
    enfocar();
    expect(capa().outerHTML).toBe(antes);
    vista.teclado(450);
    expect(puesto()).toEqual({ teclado: 'abierto', alto: '450px', abajo: '350px' });
    vista.sinTeclado();
    expect(puesto()).toEqual(NADA);
  });

  it('en iOS el área visible puede estar desplazada: cuenta lo que tapa abajo, no lo que falta de alto', () => {
    hoja();
    enfocar();
    vista.teclado(450, 120);
    expect(puesto()).toEqual({ teclado: 'abierto', alto: '450px', abajo: '230px' });
    // Sólo se desplazó (evento `scroll`): la hoja lo sigue, y nunca un tapado negativo.
    vista.cambiar({ offsetTop: 400 }, 'scroll');
    expect(puesto().abajo).toBe('0px');
  });

  // Medidas con Safari y Chrome de los simuladores (T-4.100, 26 de diciembre de 2026): alto de la página, lo visible y
  // cuánto está desplazado. Lo que la hoja sube es lo que queda **debajo** de lo visible: en Android, nada.
  // @ac AC-42.6
  it.each([
    { donde: 'iOS 26.2, iPhone 17', pagina: 714, visible: 404, offsetTop: 0, debajo: 310 },
    { donde: 'iOS 18.6, iPhone 16', pagina: 659, visible: 435.7, offsetTop: 0, debajo: 223.3 },
    { donde: 'Android, Chrome 133', pagina: 783, visible: 467, offsetTop: 316, debajo: 0 },
  ])('$donde: sube $debajo y su alto se cuenta sobre los $visible visibles', ({ pagina, visible, offsetTop, debajo }) => {
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(pagina);
    hoja();
    enfocar();
    vista.teclado(visible, offsetTop);
    expect(puesto().alto).toBe(`${visible}px`);
    expect(Number.parseFloat(puesto().abajo)).toBeCloseTo(debajo, 1);
  });

  it('sin un campo de texto enfocado no hace nada: una barra del navegador no mueve las hojas', () => {
    hoja(
      <>
        <input aria-label="Nota" />
        <input type="checkbox" aria-label="Casilla" />
        <button type="button">Otro</button>
      </>,
    );
    vista.teclado(450);
    expect(puesto()).toEqual(NADA);
    act(() => screen.getByRole('checkbox').focus());
    vista.teclado(449);
    expect(puesto()).toEqual(NADA);
    act(() => screen.getByRole('button', { name: 'Otro' }).focus());
    vista.teclado(448);
    expect(puesto()).toEqual(NADA);
  });

  it('una diferencia pequeña no es un teclado', () => {
    hoja();
    enfocar();
    vista.teclado(770);
    expect(puesto()).toEqual(NADA);
    vista.teclado(768);
    expect(puesto().teclado).toBe('abierto');
  });

  it('con zoom no recoloca nada, ni para poner ni para quitar', () => {
    hoja();
    enfocar();
    vista.cambiar({ height: 400, scale: 2 });
    expect(puesto()).toEqual(NADA);
    vista.cambiar({ height: 450, scale: 1 });
    vista.cambiar({ height: 225, scale: 2 });
    expect(puesto()).toEqual({ teclado: 'abierto', alto: '450px', abajo: '350px' });
  });

  it('perder el foco no la mueve: la mueve el teclado cuando baja', () => {
    hoja();
    enfocar();
    vista.teclado(450);
    act(() => screen.getByRole('textbox', { name: 'Nota' }).blur());
    expect(puesto().teclado).toBe('abierto');
    vista.sinTeclado();
    expect(puesto()).toEqual(NADA);
  });

  it('con muy poco a la vista (teléfono girado) se marca para desplazar la hoja entera', () => {
    hoja();
    enfocar();
    vista.teclado(299);
    expect(puesto().teclado).toBe('bajo');
    vista.teclado(300);
    expect(puesto().teclado).toBe('abierto');
  });

  it('una hoja que se abre con el teclado ya arriba y su campo enfocado se coloca al abrir', () => {
    vista.height = 450;
    // eslint-disable-next-line jsx-a11y/no-autofocus
    hoja(<input aria-label="Nota" autoFocus />);
    expect(puesto()).toEqual({ teclado: 'abierto', alto: '450px', abajo: '350px' });
  });

  it('en un navegador sin `visualViewport` no hace nada ni falla', () => {
    Reflect.deleteProperty(window, 'visualViewport');
    const montada = hoja();
    enfocar();
    expect(puesto()).toEqual(NADA);
    montada.unmount();
  });

  it('entre el mousedown y el click no se mueve nada; se recoloca después del click', () => {
    let alClic: ReturnType<typeof puesto> | null = null;
    hoja(
      <>
        <input aria-label="Nota" />
        <button type="button" onClick={() => (alClic = puesto())}>
          Entrar
        </button>
      </>,
    );
    enfocar();
    vista.teclado(450);
    const boton = screen.getByRole('button', { name: 'Entrar' });
    fireEvent.mouseDown(boton);
    act(() => screen.getByRole('textbox', { name: 'Nota' }).blur());
    vista.sinTeclado(); // el teclado ya bajó y el dedo sigue puesto
    act(() => void vi.advanceTimersByTime(1000));
    expect(puesto().abajo).toBe('350px');
    fireEvent.mouseUp(boton);
    fireEvent.click(boton); // en el navegador sale en la misma tarea que el `mouseup`
    expect(alClic).toEqual({ teclado: 'abierto', alto: '450px', abajo: '350px' });
    pasar();
    expect(puesto()).toEqual(NADA);
  });

  it.each(['pointercancel', 'dragend'])('si no llega el mouseup, «%s» también la suelta', (evento) => {
    hoja();
    enfocar();
    vista.teclado(450);
    fireEvent.mouseDown(screen.getByRole('textbox', { name: 'Nota' }));
    vista.teclado(500);
    act(() => void document.dispatchEvent(new Event(evento)));
    pasar();
    expect(puesto().alto).toBe('500px');
  });

  it('cerrarla con el teclado abierto no deja oyentes ni temporizadores', () => {
    function Padre() {
      const [abierta, setAbierta] = useState(true);
      return (
        <HojaInferior abierta={abierta} onCerrar={() => setAbierta(false)} titulo="Mi orden">
          <input aria-label="Nota" />
        </HojaInferior>
      );
    }
    const quitados = vi.spyOn(document, 'removeEventListener');
    const puestos = vi.spyOn(document, 'addEventListener');
    render(<Padre />);
    enfocar();
    vista.teclado(450);
    expect(vista.oyentes.length).toBeGreaterThan(0);
    const ajenos = vi.getTimerCount(); // los que ya había (jsdom al enfocar)
    fireEvent.mouseDown(screen.getByRole('textbox', { name: 'Nota' }));
    fireEvent.mouseUp(screen.getByRole('textbox', { name: 'Nota' })); // queda un temporizador en camino
    expect(vi.getTimerCount()).toBe(ajenos + 1);
    act(() => void fireEvent.keyDown(document, { key: 'Escape' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(vista.oyentes.length).toBe(0);
    expect(vi.getTimerCount()).toBe(ajenos);
    for (const [tipo, oyente, captura] of puestos.mock.calls) expect(quitados.mock.calls).toContainEqual(captura === undefined ? [tipo, oyente] : [tipo, oyente, captura]);
  });

  it('dos hojas que se relevan: la que entra empieza como hoy y la que sale no deja nada', () => {
    function Relevo() {
      const [otra, setOtra] = useState(false);
      return (
        <>
          <HojaInferior abierta={!otra} onCerrar={() => undefined} titulo="Primera">
            <input aria-label="Nota" />
          </HojaInferior>
          <HojaInferior abierta={otra} onCerrar={() => undefined} titulo="Segunda">
            <p>sin campos</p>
          </HojaInferior>
          <button type="button" onClick={() => setOtra(true)}>
            Relevar
          </button>
        </>
      );
    }
    render(<Relevo />);
    enfocar();
    vista.teclado(450);
    fireEvent.click(screen.getByText('Relevar'));
    expect(screen.getByRole('dialog', { name: 'Segunda' })).toBeInTheDocument();
    expect(puesto()).toEqual(NADA);
    vista.sinTeclado();
    expect(vista.oyentes.length).toBe(2); // sólo los de la que está abierta
  });
});

describe('el campo enfocado queda a la vista (T-4.104)', () => {
  /** La caja visible va de 100 a 400; las piezas, donde diga la prueba. */
  function montar(piezas: { campo: number; etiqueta?: number; boton?: number; juntos?: boolean }) {
    hoja(
      <>
        <label htmlFor="nota">Etiqueta</label>
        <input id="nota" aria-label="Nota" />
        <button type="button" data-junto-al-campo={piezas.juntos ? true : undefined}>
          Entrar
        </button>
      </>,
    );
    medir(contenido(), 100, 300);
    medir(screen.getByRole('textbox'), piezas.campo, 64);
    medir(screen.getByText('Etiqueta'), piezas.etiqueta ?? piezas.campo, 0);
    medir(screen.getByRole('button', { name: 'Entrar' }), piezas.boton ?? 0, 50);
    contenido().scrollTop = 0;
    enfocar();
    vista.teclado(450);
    return contenido().scrollTop;
  }

  it('lo que ya se ve con su aire no se desplaza', () => expect(montar({ campo: 200 })).toBe(0));

  it('lo de abajo se sube lo justo, con 8 px de aire', () => expect(montar({ campo: 380 })).toBe(380 + 64 + 8 - 400));

  it('su etiqueta también queda a la vista', () => expect(montar({ campo: 120, etiqueta: 60 })).toBe(60 - 8 - 100));

  it('con lo marcado «junto al campo» se ve también el botón', () => expect(montar({ campo: 250, boton: 400, juntos: true })).toBe(400 + 50 + 8 - 400));

  it('sin la marca el botón no cuenta', () => expect(montar({ campo: 250, boton: 400 })).toBe(0));

  it('si no cabe todo, manda lo de arriba: el campo no se sale por buscar el botón', () => expect(montar({ campo: 200, boton: 900, juntos: true })).toBe(200 - 8 - 100));

  it('que el área visible se desplace no vuelve a mover lo de dentro; que cambie de alto, sí', () => {
    montar({ campo: 380 });
    contenido().scrollTop = 0; // la persona desplazó la hoja a mano
    vista.cambiar({ offsetTop: 20 }, 'scroll');
    expect(contenido().scrollTop).toBe(0);
    vista.teclado(400);
    expect(contenido().scrollTop).toBeGreaterThan(0);
  });

  it('al volver al campo con el teclado todavía arriba se deja a la vista otra vez: pudo salir una frase', () => {
    montar({ campo: 250, boton: 360, juntos: true });
    act(() => screen.getByRole('textbox').blur());
    medir(screen.getByRole('button', { name: 'Entrar' }), 420, 50);
    contenido().scrollTop = 0;
    enfocar();
    expect(contenido().scrollTop).toBe(420 + 50 + 8 - 400);
  });

  it('si con la etiqueta no cabe, cede la etiqueta: el campo no se queda fuera por enseñarla', () => {
    expect(montar({ campo: 350, etiqueta: 20 })).toBe(350 + 64 + 8 - 400);
  });

  it('con una cabecera alta (letra grande) se desplaza la hoja entera aunque se vea bastante', () => {
    hoja();
    Object.defineProperty(contenido(), 'offsetTop', { configurable: true, value: 260 });
    enfocar();
    vista.teclado(450);
    expect(capa().dataset.teclado).toBe('bajo');
    vista.teclado(470);
    expect(capa().dataset.teclado).toBe('abierto');
  });

  // @ac AC-50.27
  it('el pie de una página también cuenta: con lo que queda entre los dos no se escribe', () => {
    const { rerender } = render(<div />);
    const pagina = (alto: number) => {
      rerender(
        <div>
          <div key={alto} data-testid="capa">
            <main>
              <div data-testid="contenido">
                <input aria-label="Nota" />
              </div>
              <div data-pie="" />
            </main>
          </div>
        </div>,
      );
      const [laCapa, elContenido] = [screen.getByTestId('capa'), screen.getByTestId('contenido')];
      Object.defineProperty(elContenido, 'offsetTop', { configurable: true, value: 100 });
      Object.defineProperty(laCapa.querySelector('[data-pie]')!, 'offsetHeight', { configurable: true, value: alto });
      enfocar();
      const soltar = seguirElTeclado(laCapa, laCapa.querySelector('main')!, elContenido);
      vista.teclado(400); // 400 a la vista, menos 100 de encabezado y el pie
      const como = laCapa.dataset.teclado;
      soltar();
      return como;
    };
    expect(pagina(0)).toBe('abierto');
    expect(pagina(100)).toBe('abierto');
    expect(pagina(101)).toBe('bajo');
  });

  it('con muy poco a la vista lo que se desplaza es la hoja', () => {
    hoja();
    medir(screen.getByRole('dialog'), 10, 200);
    medir(screen.getByRole('textbox'), 300, 64);
    screen.getByRole('dialog').scrollTop = 0;
    enfocar();
    vista.teclado(210);
    expect(screen.getByRole('dialog').scrollTop).toBe(300 + 64 + 8 - 210);
  });
});
