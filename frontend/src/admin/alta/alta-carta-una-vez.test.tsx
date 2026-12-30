// Subir la carta cuando se pierde la respuesta (T-4.141): se lee, y se paga, una sola vez.
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { crearServicioSimulado, type OpcionesSimulado } from '../../mocks/servicioSimulado';
import { SIN_RESPUESTA } from '../../mocks/unaVez';
import { leerIntento, VIGENCIA_INTENTO_MS } from '../gestion/intentos';
import { PLAZO_MS } from '../gestion/plazo';
import { PLAZO_SUBIR_MS } from './cartaEnDuda';
import PasoCarta from './PasoCarta';
import type { Restaurante } from './tipos';

const RID = '00000000-0000-4000-8000-0000000000a1';
const LUGAR = `importacion/${RID}`;
const NO_SE_SUBIO = 'No pudimos subir tu carta. Inténtalo de nuevo.';
const LO_COMPROBAMOS = 'No nos llegó la respuesta y no sabemos si tu carta quedó subida. Lo seguimos comprobando; no se lee dos veces.';
const YA_NOS_HABIA_LLEGADO =
  'Esta carta ya nos había llegado: puede ser la última que elegiste o una que subiste antes. Revísala, y si no es la que querías, toca «Subir otro archivo».';
const LA_QUE_FALLO_YA_ESTABA =
  'La que no pudimos leer ya nos había llegado: puede ser la última que elegiste o una que subiste antes. Para leer la que quieres, toca «Subir otro archivo» y elígela otra vez.';
/** Lo que tarda el servidor como mucho, y la pregunta que sigue (cada 10 s, ±20 %). */
const YA_NO_PUEDE_LLEGAR = PLAZO_SUBIR_MS + 15_000;
const TOCA_COMPROBAR = 'No sabemos si tu carta quedó subida. Revisa tu conexión y toca «Comprobar»: si ya está, no se lee otra vez.';

const carta = (nombre = 'carta de Lupe Pérez.pdf', texto = '%PDF-1.4') => new File([texto], nombre, { type: 'application/pdf', lastModified: 1 });
const OTRA = carta('otra.pdf', '%PDF-1.4 más larga');

async function avanzar(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const abiertas: (() => void)[] = [];
type Sim = ReturnType<typeof crearServicioSimulado>;
function montar(sim: Sim) {
  const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const alCambiar = vi.fn();
  const vista = render(
    <MemoryRouter>
      <PasoCarta
        servicio={sim.servicio}
        restaurante={{ id: RID } as Restaurante}
        alTenerBorrador={vi.fn()}
        alCapturarAMano={vi.fn()}
        importacionInicial={null}
        alCambiarImportacion={alCambiar}
        alYaConfirmada={vi.fn()}
      />
    </MemoryRouter>,
  );
  abiertas.push(vista.unmount);
  return { sim, u, vista, alCambiar };
}
const nuevo = (opciones: OpcionesSimulado = { sinTerminar: true }) => montar(crearServicioSimulado(opciones));
type M = ReturnType<typeof montar>;

const elegir = (m: M, archivo = carta()) => m.u.upload(screen.getByLabelText(/^(Elegir|Cambiar) archivo$/), archivo);
const subirOtro = () => screen.getByRole('button', { name: 'Subir otro archivo' });
const boton = () => screen.getByRole('button', { name: 'Subir y leer mi carta' });
const subir = async (m: M, archivo = carta()) => {
  await elegir(m, archivo);
  await waitFor(() => expect(boton()).toBeEnabled());
  await m.u.click(boton());
};
const leyendo = () => screen.findByRole('heading', { name: 'Estamos leyendo tu carta' });
const comprobar = () => screen.queryByRole('button', { name: 'Comprobar' });
/** Lo que se mandó cada vez: el nombre del archivo, o `null` si sólo se preguntó. */
const mandados = ({ sim }: M) => sim.llamadas.filter((l) => l.metodo === 'subirCarta').map((l) => l.argumentos[0]);
const claves = ({ sim }: M) => new Set(sim.llamadas.filter((l) => l.metodo === 'subirCarta').map((l) => l.argumentos[3]));
/** El próximo envío con archivo se corta y el servidor lo sigue haciendo. Devuelve cómo dejarlo terminar. */
function cortarYSeguir({ sim }: M) {
  const deVerdad = sim.servicio.subirCarta;
  let terminar = async () => {};
  vi.spyOn(sim.servicio, 'subirCarta').mockImplementationOnce(async (...a) => {
    terminar = async () => void (await deVerdad(...a));
    throw SIN_RESPUESTA;
  });
  return () => terminar();
}
/** Recargar: otra página con el mismo navegador y el mismo servidor. */
function recargar(m: M) {
  m.vista.unmount();
  return montar(m.sim);
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.clear();
});
afterEach(() => {
  abiertas.splice(0).forEach((cerrar) => cerrar());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('la carta, si se pierde la respuesta', () => {
  // @ac AC-25.1
  it('ya había quedado: pregunta sola, sin mandar otra vez el archivo, y sigue con ésa', async () => {
    const m = nuevo();
    m.sim.perderRespuesta('subirCarta');
    await subir(m);
    expect(await screen.findByRole('alert')).toHaveTextContent(LO_COMPROBAMOS);
    expect(document.body).not.toHaveTextContent(NO_SE_SUBIO);
    await avanzar(5_000);
    await leyendo();
    expect(mandados(m)).toEqual(['carta de Lupe Pérez.pdf', null]);
    expect(claves(m).size).toBe(1);
    expect(m.sim.lecturas()).toBe(1);
    expect(screen.queryByText(YA_NOS_HABIA_LLEGADO)).toBeNull(); // es la que mandó: no hay nada que contarle
  });

  // @ac AC-25.1
  it('el navegador la mandó dos veces con un solo toque: es la misma y no se dice nada', async () => {
    const m = nuevo();
    const deVerdad = m.sim.servicio.subirCarta;
    vi.spyOn(m.sim.servicio, 'subirCarta').mockImplementationOnce(async (...a) => {
      await deVerdad(...a);
      return deVerdad(...a);
    });
    await subir(m);
    await leyendo();
    expect(m.sim.lecturas()).toBe(1);
    expect(screen.queryByText(YA_NOS_HABIA_LLEGADO)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // @ac AC-25.1
  it('no había llegado: se dice, no se manda sola, y otro toque la sube con la misma clave', async () => {
    const m = nuevo();
    m.sim.fallarUnaVez('subirCarta', SIN_RESPUESTA);
    await subir(m);
    await screen.findByText(LO_COMPROBAMOS);
    await avanzar(YA_NO_PUEDE_LLEGAR);
    expect(screen.getByRole('alert')).toHaveTextContent(NO_SE_SUBIO);
    expect(comprobar()).toBeNull();
    const van = mandados(m);
    expect(van.filter((x) => x !== null)).toHaveLength(1);
    await avanzar(200_000);
    expect(mandados(m)).toEqual(van); // ya se supo: no pregunta más
    await m.u.click(boton());
    await leyendo();
    expect(claves(m).size).toBe(1);
    expect(m.sim.lecturas()).toBe(1);
  });

  // @ac AC-25.1
  it('mientras el servidor pueda terminarla, «no ha llegado» no es un no: lo sigue preguntando, y aparece sola', async () => {
    const m = nuevo();
    const termina = cortarYSeguir(m);
    await subir(m);
    await avanzar(PLAZO_SUBIR_MS - 20_000);
    expect(screen.getByRole('alert')).toHaveTextContent(LO_COMPROBAMOS);
    expect(document.body).not.toHaveTextContent(NO_SE_SUBIO);
    expect(mandados(m).length).toBeGreaterThan(3); // ya preguntó varias veces y no estaba
    await termina();
    await avanzar(13_000);
    await leyendo();
    expect(screen.queryByText(YA_NOS_HABIA_LLEGADO)).toBeNull();
    expect(mandados(m).filter((x) => x === null).length + 1).toBe(mandados(m).length); // el archivo no vuelve a salir
    expect(m.sim.lecturas()).toBe(1);
  });

  // @ac AC-25.1
  it('y al recargar, igual: cuenta desde que se mandó, no desde que se recargó', async () => {
    const m = nuevo();
    const termina = cortarYSeguir(m);
    await subir(m);
    await avanzar(60_000);
    const otra = recargar(m);
    await avanzar(PLAZO_SUBIR_MS - 80_000);
    expect(screen.getByRole('alert')).toHaveTextContent(LO_COMPROBAMOS);
    expect(document.body).not.toHaveTextContent(NO_SE_SUBIO);
    await termina();
    await avanzar(13_000);
    await leyendo();
    expect(otra.sim.lecturas()).toBe(1);
  });

  // @ac AC-25.1
  it('cuenta desde el último envío: el segundo toque también puede venir en camino, y se recuerda al recargar', async () => {
    const m = nuevo();
    m.sim.fallarUnaVez('subirCarta', SIN_RESPUESTA);
    await subir(m);
    expect(leerIntento(LUGAR)).not.toHaveProperty('enviado'); // el primero ya lo dice `desde`
    await avanzar(YA_NO_PUEDE_LLEGAR);
    expect(screen.getByRole('alert')).toHaveTextContent(NO_SE_SUBIO);
    const termina = cortarYSeguir(m);
    await m.u.click(boton());
    await screen.findByText(LO_COMPROBAMOS);
    expect(leerIntento(LUGAR)!.enviado! - leerIntento(LUGAR)!.desde).toBeGreaterThan(PLAZO_SUBIR_MS);
    recargar(m);
    await avanzar(PLAZO_SUBIR_MS - 20_000);
    expect(screen.getByRole('alert')).toHaveTextContent(LO_COMPROBAMOS);
    await termina();
    await avanzar(13_000);
    await leyendo();
    expect(m.sim.lecturas()).toBe(1);
  });

  it('sin red, pregunta un rato y después espera a «Comprobar»', async () => {
    const m = nuevo();
    m.sim.perderRespuesta('subirCarta', 1_000);
    await subir(m);
    await avanzar(200_000);
    expect(screen.getByRole('alert')).toHaveTextContent(TOCA_COMPROBAR);
    const van = mandados(m).length;
    expect(van).toBeGreaterThan(2);
    await avanzar(600_000);
    expect(mandados(m)).toHaveLength(van);
    m.sim.perderRespuesta('subirCarta', -10_000);
    await m.u.click(comprobar()!);
    await leyendo();
    expect(mandados(m).filter((x) => x !== null)).toHaveLength(1); // el archivo, una sola vez
    expect(m.sim.lecturas()).toBe(1);
  });

  // @ac AC-25.1
  it('tras recargar pregunta sola y aparece la que quedó, sin guardar el nombre del archivo', async () => {
    const m = nuevo();
    m.sim.perderRespuesta('subirCarta');
    await subir(m);
    await screen.findByText(LO_COMPROBAMOS);
    expect(JSON.stringify({ ...window.localStorage })).not.toMatch(/Lupe|\.pdf/);
    expect(leerIntento(LUGAR)?.datos).toEqual({ peso: 8, fecha: 1 });
    const otra = recargar(m);
    await leyendo();
    expect(mandados(otra)).toEqual(['carta de Lupe Pérez.pdf', null]);
    expect(otra.alCambiar).toHaveBeenCalledTimes(1);
    expect(m.sim.lecturas()).toBe(1);
  });

  // @ac AC-25.1
  it('tras recargar y sin haber llegado, lo dice, y la que se elija va con la misma clave', async () => {
    const m = nuevo();
    m.sim.fallarUnaVez('subirCarta', SIN_RESPUESTA);
    await subir(m);
    await screen.findByText(LO_COMPROBAMOS);
    await avanzar(PLAZO_SUBIR_MS);
    const otra = recargar(m);
    expect(await screen.findByText(NO_SE_SUBIO)).toBeInTheDocument();
    await subir(otra);
    await leyendo();
    expect(claves(otra).size).toBe(1);
    expect(m.sim.lecturas()).toBe(1);
    expect(screen.queryByText(YA_NOS_HABIA_LLEGADO)).toBeNull();
  });

  // @ac AC-25.1
  it('tras recargar, elegir el mismo archivo no lo vuelve otro: es el que mandó y no hay nada que contarle', async () => {
    const m = nuevo();
    const termina = cortarYSeguir(m);
    await subir(m);
    const otra = recargar(m);
    await elegir(otra);
    await termina();
    await otra.u.click(boton());
    await leyendo();
    expect(m.sim.lecturas()).toBe(1);
    expect(screen.queryByText(YA_NOS_HABIA_LLEGADO)).toBeNull();
  });

  // @ac AC-25.1
  it('sale del paso a media subida: se corta, y al volver aparece si alcanzó a llegar', async () => {
    const m = nuevo();
    const deVerdad = m.sim.servicio.subirCarta;
    let señal: AbortSignal | undefined;
    vi.spyOn(m.sim.servicio, 'subirCarta').mockImplementationOnce(async (rid, archivo, signal, unaVez) => {
      señal = signal;
      await deVerdad(rid, archivo, signal, unaVez);
      return new Promise((_, no) => signal!.addEventListener('abort', () => no(SIN_RESPUESTA)));
    });
    await subir(m);
    recargar(m);
    expect(señal!.aborted).toBe(true);
    await leyendo();
    expect(m.sim.lecturas()).toBe(1);
  });

  // @ac AC-25.1
  it('si entretanto eligió otro archivo, dice que puede ser el de antes y deja subir el otro', async () => {
    const m = nuevo();
    m.sim.perderRespuesta('subirCarta');
    await subir(m);
    await screen.findByText(LO_COMPROBAMOS);
    await elegir(m, OTRA);
    await screen.findByText(TOCA_COMPROBAR); // ya no pregunta sola
    await avanzar(20_000);
    expect(mandados(m)).toHaveLength(1);
    await m.u.click(boton());
    await leyendo();
    expect(screen.getByText(YA_NOS_HABIA_LLEGADO)).toBeInTheDocument();
    expect(m.sim.lecturas()).toBe(1);
    await m.u.click(subirOtro());
    await subir(m, OTRA);
    await leyendo();
    expect(m.sim.lecturas()).toBe(2); // ésta sí se pidió
    expect(claves(m).size).toBe(2);
    expect(screen.queryByText(YA_NOS_HABIA_LLEGADO)).toBeNull();
  });

  it('y si la de antes ya se leyó, también se dice', async () => {
    const m = nuevo({ consultasAntesDeTerminar: 0 });
    m.sim.perderRespuesta('subirCarta');
    await subir(m);
    await screen.findByText(LO_COMPROBAMOS);
    await elegir(m, OTRA);
    await m.u.click(boton());
    await avanzar(4_000); // el sondeo de la lectura
    expect(screen.getByRole('heading', { name: '¡Ya leímos tu carta!' })).toBeInTheDocument();
    expect(screen.getByText(YA_NOS_HABIA_LLEGADO)).toBeInTheDocument();
    expect(subirOtro()).toBeInTheDocument();
  });

  // @ac AC-25.1
  it('la de antes nunca llegó y la que se lee es la última: no dice que es la de antes', async () => {
    const m = nuevo();
    m.sim.fallarUnaVez('subirCarta', SIN_RESPUESTA);
    await subir(m);
    await screen.findByText(LO_COMPROBAMOS);
    m.sim.perderRespuesta('subirCarta');
    await subir(m, OTRA);
    await avanzar(5_000);
    await leyendo();
    expect(mandados(m).at(-1)).toBeNull(); // la encontró preguntando: no se sabe cuál de las dos quedó
    expect(screen.getByText(YA_NOS_HABIA_LLEGADO)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/leemos ésa|la carta que subiste antes/);
  });

  // @ac AC-25.1 AC-25.4
  it.each([
    ['no se pudo leer', 'fallido', { errorMensaje: 'No encontramos platillos.' }],
    ['no dejó borrador', 'listo-sin-resultado', {}],
  ] as const)('si la de antes %s, dice que puede no ser la que quiere antes de ofrecer «Reintentar»', async (_caso, final, mas) => {
    const m = nuevo({ final, consultasAntesDeTerminar: 0, ...mas });
    m.sim.perderRespuesta('subirCarta');
    await subir(m);
    await screen.findByText(LO_COMPROBAMOS);
    await elegir(m, OTRA);
    await m.u.click(boton());
    await avanzar(4_000);
    expect(screen.getByRole('heading', { name: 'No pudimos leer tu carta' })).toBeInTheDocument();
    const nota = screen.getByText(LA_QUE_FALLO_YA_ESTABA);
    expect(nota.compareDocumentPosition(subirOtro()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(YA_NOS_HABIA_LLEGADO)).toBeNull();
  });

  // @ac AC-25.4
  it('y si la que falló es la que mandó, no hay nada que contar', async () => {
    const m = nuevo({ final: 'fallido', consultasAntesDeTerminar: 0 });
    m.sim.perderRespuesta('subirCarta');
    await subir(m);
    await avanzar(5_000);
    await avanzar(4_000);
    expect(screen.getByRole('heading', { name: 'No pudimos leer tu carta' })).toBeInTheDocument();
    expect(screen.queryByText(LA_QUE_FALLO_YA_ESTABA)).toBeNull();
  });

  it('una subida lenta no se da por perdida antes de lo que tarda el servidor; una pregunta, a los 15 s', async () => {
    const m = nuevo();
    const llamadas = vi.spyOn(m.sim.servicio, 'subirCarta').mockImplementation(() => new Promise(() => undefined));
    await subir(m);
    await avanzar(PLAZO_SUBIR_MS - 1_000);
    expect(screen.queryByRole('alert')).toBeNull();
    await avanzar(1_100);
    expect(screen.getByRole('alert')).toHaveTextContent('no sabemos si tu carta quedó subida');
    await avanzar(5_000);
    expect(llamadas).toHaveBeenCalledTimes(2);
    expect(llamadas.mock.calls[1]![1]).toBeNull();
    await avanzar(PLAZO_MS);
    expect((llamadas.mock.calls[1]![2] as AbortSignal).aborted).toBe(true);
  });

  it('a las 23 h ya no se puede saber: el toque no sube nada y lo dice; el siguiente sí', async () => {
    const m = nuevo();
    m.sim.fallarUnaVez('subirCarta', SIN_RESPUESTA);
    await subir(m);
    await screen.findByText(LO_COMPROBAMOS);
    await elegir(m, OTRA);
    vi.setSystemTime(Date.now() + VIGENCIA_INTENTO_MS);
    await m.u.click(boton());
    expect(await screen.findByText('No sabemos si se guardó. Toca «Subir y leer mi carta» otra vez para asegurarte.')).toBeInTheDocument();
    expect(mandados(m)).toHaveLength(1);
    await m.u.click(boton());
    await leyendo();
    expect(claves(m).size).toBe(2);
  });
});

describe('la carta, cuando Carta dice que no', () => {
  it.each([
    ['la cuota del día', new ErrorApi(429, 'CUOTA_DE_IMPORTACIONES', 'Hoy ya se leyeron 10 cartas.')],
    ['sin lectura disponible', new ErrorApi(503, 'IMPORTACION_NO_DISPONIBLE', 'Hoy no podemos leer cartas.')],
    ['el almacén caído', new ErrorApi(503, 'ALMACEN_NO_DISPONIBLE', 'No pudimos guardar tu archivo.')],
    ['una subida que no terminó', new ErrorApi(408, 'SUBIDA_INCOMPLETA', 'La subida tardó demasiado.')],
    ['tres en curso', new ErrorApi(409, 'IMPORTACION_EN_CURSO', 'Ya hay tres cartas leyéndose.')],
    ['un archivo que no sirve', new ErrorApi(415, 'TIPO_NO_SOPORTADO', 'Ese archivo no es una carta.')],
  ])('%s: dice por qué en vez de «no sabemos», y no pregunta', async (_caso, error) => {
    const m = nuevo();
    m.sim.fallarUnaVez('subirCarta', error);
    await subir(m);
    expect(await screen.findByRole('alert')).toHaveTextContent(error.message);
    await avanzar(60_000);
    expect(mandados(m)).toHaveLength(1);
    expect(leerIntento(LUGAR)).toBeNull();
    expect(comprobar()).toBeNull();
  });

  it.each([
    ['un 429 de tasa', new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'Espera un momento.')],
    ['un 503 de la fila', new ErrorApi(503, 'SERVICIO_OCUPADO', 'Hay muchas fotos en cola.')],
    ['un 503 que no escribió Carta', new ErrorApi(503, 'ERROR_INTERNO', 'Algo salió mal.')],
  ])('%s no lo dice: pregunta', async (_caso, error) => {
    const m = nuevo();
    m.sim.fallarUnaVez('subirCarta', error);
    await subir(m);
    await screen.findByText(LO_COMPROBAMOS);
    await avanzar(5_000);
    expect(mandados(m)).toEqual(['carta de Lupe Pérez.pdf', null]);
  });

  it.each([
    ['un tipo que no se lee', new ErrorApi(415, 'TIPO_NO_SOPORTADO', 'Ese archivo no es una carta.')],
    ['un PDF dañado', new ErrorApi(422, 'ARCHIVO_NO_VALIDO', 'No pudimos abrir el PDF.')],
  ])('%s tampoco sirvió la vez que no contestó: ya no hay duda, y el siguiente archivo es otro intento', async (_caso, error) => {
    const m = nuevo();
    m.sim.fallarUnaVez('subirCarta', SIN_RESPUESTA);
    await subir(m);
    await avanzar(5_000);
    expect(leerIntento(LUGAR)).not.toBeNull();
    m.sim.fallarUnaVez('subirCarta', error);
    await m.u.click(boton());
    expect(await screen.findByText(error.message)).toBeInTheDocument();
    expect(leerIntento(LUGAR)).toBeNull();
    await subir(m, OTRA);
    await leyendo();
    expect(claves(m).size).toBe(2);
  });

  it('una respuesta sin la importación no es ninguna: pregunta', async () => {
    const m = nuevo();
    const { subirCarta } = m.sim.servicio;
    let veces = 0;
    m.sim.servicio.subirCarta = async (...a) => {
      const llego = await subirCarta(...a);
      return veces++ === 0 ? ({} as typeof llego) : llego;
    };
    await subir(m);
    await screen.findByText(LO_COMPROBAMOS);
    await avanzar(5_000);
    await leyendo();
    expect(mandados(m)).toEqual(['carta de Lupe Pérez.pdf', null]);
  });

  // @ac AC-25.1
  it('que no quepa otra no dice nada de la que se quedó sin respuesta: su clave se conserva', async () => {
    const m = nuevo();
    m.sim.fallarUnaVez('subirCarta', SIN_RESPUESTA);
    m.sim.fallarUnaVez('subirCarta', new ErrorApi(409, 'IMPORTACION_EN_CURSO', 'Ya hay tres cartas leyéndose.'));
    await subir(m);
    await avanzar(5_000);
    expect(screen.getByText('Ya hay tres cartas leyéndose.')).toBeInTheDocument();
    await m.u.click(boton());
    await leyendo();
    expect(claves(m).size).toBe(1);
  });
});
