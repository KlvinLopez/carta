import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';

import { Boton } from '../../compartido/componentes';
import { ErrorApi } from '../../compartido/http';
import { AvisoEnDuda } from '../gestion/AvisoEnDuda';
import { mensajeDe, sinSaber } from '../gestion/mensajes';
import { useCrearUnaVez } from '../gestion/useCrearUnaVez';
import { estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import c from './Alta.module.css';
import { ACEPTAR, pesoLegible, validarArchivo, validarFirma } from './archivo';
import { contarPlatillos, aBorrador, type Borrador } from './borrador';
import * as laCarta from './cartaEnDuda';
import type { ServicioAlta } from './servicio';
import type { Importacion, Restaurante } from './tipos';
import { enCurso, useSondeoImportacion } from './useSondeo';

const MENSAJES_LECTURA = [
  'Estamos leyendo tu carta…',
  'Separando las categorías…',
  'Buscando nombres, descripciones y precios…',
  'Revisando que los precios se lean bien…',
];
const CADA_MENSAJE_MS = 6000;
const SUBIR = 'Subir y leer mi carta';
const NO_SE_SUBIO = 'No pudimos subir tu carta. Inténtalo de nuevo.';
/** Las veces que el servidor lee una carta (`importaciones.MAX_CORRIDAS`); pasadas, reintentar es un 409. */
const MAX_CORRIDAS = 3;

function useMensajeRotativo(activo: boolean): string {
  const [indice, setIndice] = useState(0);
  useEffect(() => {
    if (!activo) return;
    const intervalo = setInterval(() => setIndice((i) => (i + 1) % MENSAJES_LECTURA.length), CADA_MENSAJE_MS);
    return () => clearInterval(intervalo);
  }, [activo]);
  return MENSAJES_LECTURA[indice]!;
}

/**
 * Paso 2 · Tu carta: sube el archivo, sondea la importación cada 3 s y, cuando está lista, entrega
 * el borrador al paso de revisión. Nada se crea en el menú hasta confirmar (AC-25.3).
 *
 * Cada lectura se paga y cuenta en la cuota del día, así que una carta se lee una sola vez aunque se pierda la respuesta (T-4.141). El
 * archivo pesa hasta 20 MB: **lo que se repite solo pregunta con la clave y no lo manda**. Mientras la que se cortó todavía pueda quedar se
 * sigue preguntando (`cartaEnDuda.todaviaNo`); pasado eso, se dice que no se subió, y el toque siguiente la manda con la misma clave. Tras recargar, o al volver a este paso, también se pregunta: preguntar no sube nada, así que no espera un toque.
 */
export default function PasoCarta({
  servicio,
  restaurante,
  alTenerBorrador,
  alCapturarAMano,
  importacionInicial,
  alCambiarImportacion,
  alYaConfirmada,
}: {
  servicio: ServicioAlta;
  restaurante: Restaurante;
  alTenerBorrador: (borrador: Borrador, importacion: Importacion) => void;
  alCapturarAMano: () => void;
  importacionInicial: Importacion | null;
  alCambiarImportacion: (importacion: Importacion | null) => void;
  /** La importación ya estaba confirmada (otra pestaña, una recarga): se sigue con las mesas. */
  alYaConfirmada: () => void;
}) {
  const [archivo, setArchivo] = useState<File | null>(null);
  const [errorArchivo, setErrorArchivo] = useState<string | null>(null);
  const [errorSubida, setErrorSubida] = useState<string | null>(null);
  const [reintentando, setReintentando] = useState(false);
  const [errorReintento, setErrorReintento] = useState<string | null>(null);
  const [arrastrando, setArrastrando] = useState(false);
  const [subida, setSubida] = useState<Importacion | null>(importacionInicial);
  const entrada = useRef<HTMLInputElement>(null);
  /** Se preguntó y ya no puede llegar: se dijo, y no hace falta decir además que no se sabe. */
  const [noHaLlegado, setNoHaLlegado] = useState(false);
  /** Lo que se lee puede no ser el último archivo que se eligió. */
  const [puedeSerOtra, setPuedeSerOtra] = useState(false);
  const subidaEnCurso = useRef<AbortController | null>(null);
  // Si el paso se desmonta con la subida en vuelo, se cancela y queda en duda: si alcanzó a llegar, al volver aparece.
  useEffect(() => () => subidaEnCurso.current?.abort(), []);

  const alta = useCrearUnaVez<laCarta.CartaPedida, Importacion>({
    lugar: laCarta.lugarDeLaCarta(restaurante.id),
    plazo: laCarta.PLAZO_SUBIR_MS,
    async mandar({ archivo }, unaVez, signal, repite) {
      const control = new AbortController();
      subidaEnCurso.current = control;
      signal.addEventListener('abort', () => control.abort());
      const nueva = await servicio.subirCarta(restaurante.id, repite ? null : archivo, control.signal, unaVez);
      if (typeof nueva?.id !== 'string') throw new ErrorApi(200, 'RESPUESTA_INVALIDA', 'La respuesta llegó incompleta.');
      return nueva;
    },
    recordar: laCarta.recordar,
    recuperar: laCarta.recuperar,
    esElMismo: laCarta.esElMismo,
    tambienEsNo: laCarta.tambienEsNo,
    todaviaNo: laCarta.todaviaNo,
    aclara: laCarta.aclaraLaCarta,
    ids: ({ id }) => [id],
    releer: async ([id], signal) => (id ? servicio.consultarImportacion(restaurante.id, id, signal) : null),
    alCrear(nueva, { repetida, otro, cambio }) {
      setPuedeSerOtra(cambio || (repetida && otro));
      setSubida(nueva);
      alCambiarImportacion(nueva);
    },
    alNegar(error) {
      const noLlego = laCarta.noHaLlegado(error);
      setNoHaLlegado(noLlego);
      setErrorSubida(noLlego ? NO_SE_SUBIO : mensajeDe(error, NO_SE_SUBIO));
    },
    alQuitarLaDuda(porque) {
      setErrorSubida(porque === 'no_quedo' ? NO_SE_SUBIO : sinSaber(SUBIR));
      return true;
    },
  });
  const { enviando: subiendo, duda, comprobar, pausar } = alta;
  useEffect(() => {
    if (!importacionInicial) comprobar(); // sin nada en duda no hace nada
    // sólo al abrir el paso
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sondeo = useSondeoImportacion(servicio, restaurante.id, subida?.id ?? null, subida);
  const estado = sondeo.importacion?.estado ?? subida?.estado;
  const leyendo = !!subida && (estado === 'pendiente' || estado === 'procesando') && !sondeo.agotado && !sondeo.error;
  const mensaje = useMensajeRotativo(leyendo);
  const yaConfirmada = estado === 'confirmado';
  // Un estado terminal sin borrador (`listo` sin resultado, uno desconocido) no puede dejar la pantalla leyendo para siempre.
  const incompleto =
    !!subida &&
    !!sondeo.importacion &&
    !enCurso(estado) &&
    estado !== 'fallido' &&
    estado !== 'confirmado' &&
    !(estado === 'listo' && sondeo.importacion.resultado);
  useEffect(() => {
    if (yaConfirmada) alYaConfirmada();
    // sólo reacciona al cambio de estado
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [yaConfirmada]);

  async function elegir(nuevo: File | undefined) {
    if (!nuevo) return;
    // Tipo y tamaño primero (sin leer nada); la firma de los primeros bytes después.
    const problema = validarArchivo(nuevo) ?? (await validarFirma(nuevo));
    setErrorArchivo(problema);
    setArchivo(problema ? null : nuevo);
    setErrorSubida(null);
    pausar();
  }

  function alElegir(evento: ChangeEvent<HTMLInputElement>) {
    void elegir(evento.target.files?.[0]);
    evento.target.value = '';
  }

  function alSoltar(evento: DragEvent) {
    evento.preventDefault();
    setArrastrando(false);
    void elegir(evento.dataTransfer.files[0]);
  }

  function subir() {
    if (!archivo) return;
    setErrorSubida(null);
    setNoHaLlegado(false);
    void alta.crear(laCarta.pedir(archivo));
  }

  async function reintentar() {
    if (!subida) return;
    setReintentando(true);
    setErrorReintento(null);
    try {
      const nueva = await servicio.reintentarImportacion(restaurante.id, subida.id);
      setSubida(nueva);
      alCambiarImportacion(nueva);
      sondeo.reiniciar(nueva);
    } catch (error) {
      setErrorReintento(
        mensajeDe(error, 'No pudimos reintentar. Inténtalo de nuevo.'),
      );
    } finally {
      setReintentando(false);
    }
  }

  function empezarDeNuevo() {
    setSubida(null);
    setArchivo(null);
    setErrorSubida(null);
    setErrorReintento(null);
    setPuedeSerOtra(false);
    alCambiarImportacion(null);
  }

  const quizaEsOtra = puedeSerOtra && (
    <div className={c.aviso}>
      <p role="status">{laCarta.YA_NOS_HABIA_LLEGADO}</p>
      <Boton variante="secundario" compacto onClick={empezarDeNuevo}>
        Subir otro archivo
      </Boton>
    </div>
  );

  // ── Listo: el borrador espera su revisión ───────────────────────────────────────────────
  if (subida && sondeo.importacion?.estado === 'listo' && sondeo.importacion.resultado) {
    const borrador = aBorrador(sondeo.importacion.resultado, sondeo.importacion.propuestas);
    const platillos = contarPlatillos(borrador);
    return (
      <section className={c.paso} aria-labelledby="titulo-carta">
        <header className={c.encabezadoPaso}>
          <h2 id="titulo-carta" className={c.tituloPaso}>
            ¡Ya leímos tu carta!
          </h2>
          <p className={c.textoPaso}>
            Encontramos {platillos} {platillos === 1 ? 'platillo' : 'platillos'} en {borrador.categorias.length}{' '}
            {borrador.categorias.length === 1 ? 'categoría' : 'categorías'}. Todavía no es tu menú: revísalo y
            corrígelo antes de confirmar.
          </p>
        </header>
        {quizaEsOtra}
        <div className={c.acciones}>
          <Boton ancho onClick={() => alTenerBorrador(borrador, sondeo.importacion!)}>
            Revisar mi carta
          </Boton>
        </div>
      </section>
    );
  }

  if (subida && yaConfirmada) {
    return (
      <div className={e.centrado} role="status">
        <div className={e.espera} aria-hidden="true" />
        <p className={e.texto}>Tu carta ya estaba confirmada. Seguimos con las mesas…</p>
      </div>
    );
  }

  // ── Fallida o sin borrador: se explica la causa y se puede reintentar o capturar a mano (AC-25.4) ──
  if (subida && (sondeo.importacion?.estado === 'fallido' || sondeo.error || incompleto)) {
    const causa =
      sondeo.importacion?.error_mensaje ??
      sondeo.error ??
      'No recibimos el borrador de tu carta. Sube el archivo otra vez o captura tus platillos a mano.';
    return (
      <section className={c.paso} aria-labelledby="titulo-carta">
        <header className={c.encabezadoPaso}>
          <h2 id="titulo-carta" className={c.tituloPaso}>
            No pudimos leer tu carta
          </h2>
          <p className={c.mensajeError} role="alert">
            {causa}
          </p>
        </header>
        {puedeSerOtra && (
          <p className={c.aviso} role="status">
            {laCarta.LA_QUE_FALLO_YA_ESTABA}
          </p>
        )}
        {errorReintento && (
          <p className={c.mensajeError} role="alert">
            {errorReintento}
          </p>
        )}
        <div className={c.acciones}>
          {sondeo.importacion?.estado === 'fallido' && sondeo.importacion.intentos < MAX_CORRIDAS && (
            <Boton ancho cargando={reintentando} onClick={() => void reintentar()}>
              Reintentar
            </Boton>
          )}
          <Boton ancho variante="secundario" onClick={empezarDeNuevo}>
            Subir otro archivo
          </Boton>
          <Boton ancho variante="fantasma" onClick={alCapturarAMano}>
            Capturar mis platillos a mano
          </Boton>
        </div>
      </section>
    );
  }

  // ── Leyendo: progreso con sondeo ──────────────────────────────────────────────────────────
  if (subida) {
    return (
      <section className={c.paso} aria-labelledby="titulo-carta">
        <header className={c.encabezadoPaso}>
          <h2 id="titulo-carta" className={c.tituloPaso}>
            Estamos leyendo tu carta
          </h2>
          <p className={c.textoPaso}>Puedes dejar esta pantalla abierta; avisamos en cuanto esté lista.</p>
        </header>
        <div className={c.progreso} role="status">
          <div className={e.espera} aria-hidden="true" />
          <span className={c.srSolo}>Leyendo tu carta…</span>
          <p className={c.mensajeProgreso} aria-hidden="true">
            {mensaje}
          </p>
        </div>
        {quizaEsOtra}
        {sondeo.sinRed && (
          <p className={c.aviso} role="status">
            Perdimos la conexión un momento. Seguimos intentando; tu carta no se pierde.
          </p>
        )}
        {sondeo.fallaServidor && !sondeo.sinRed && (
          <p className={c.aviso} role="status">
            El servidor no respondió. Seguimos intentando; tu carta no se pierde.
          </p>
        )}
        {sondeo.lento && !sondeo.agotado && (
          <div className={c.aviso} role="status">
            <p>Está tardando más de lo normal. Puedes seguir esperando o capturar tus platillos a mano.</p>
            <Boton variante="secundario" compacto onClick={alCapturarAMano}>
              Capturar a mano
            </Boton>
          </div>
        )}
        {sondeo.agotado && (
          <div className={c.aviso} role="alert">
            <p>Dejamos de revisar porque ya pasó mucho tiempo. Tu carta puede seguir en proceso.</p>
            <div className={c.fila}>
              <Boton compacto onClick={sondeo.reanudar}>
                Seguir esperando
              </Boton>
              <Boton variante="secundario" compacto onClick={alCapturarAMano}>
                Capturar a mano
              </Boton>
            </div>
          </div>
        )}
      </section>
    );
  }

  // ── Elegir y subir ────────────────────────────────────────────────────────────────────────
  return (
    <section className={c.paso} aria-labelledby="titulo-carta">
      <header className={c.encabezadoPaso}>
        <h2 id="titulo-carta" className={c.tituloPaso}>
          Sube tu carta
        </h2>
        <p className={c.textoPaso}>
          Un PDF o una foto nítida de tu carta. Nosotros la leemos y tú revisas todo antes de publicar.
        </p>
      </header>
      <div
        className={[c.zona, arrastrando ? c.zonaActiva : ''].filter(Boolean).join(' ')}
        onDragOver={(ev) => {
          ev.preventDefault();
          setArrastrando(true);
        }}
        onDragLeave={() => setArrastrando(false)}
        onDrop={alSoltar}
      >
        <input
          ref={entrada}
          id="archivo-carta"
          className={c.srSolo}
          type="file"
          accept={ACEPTAR}
          onChange={alElegir}
        />
        <label htmlFor="archivo-carta" className={c.botonArchivo}>
          {archivo ? 'Cambiar archivo' : 'Elegir archivo'}
        </label>
        {archivo ? (
          <p className={c.archivoElegido}>
            <strong>{archivo.name}</strong> · {pesoLegible(archivo.size)}
          </p>
        ) : (
          <p className={c.ayuda}>PDF, JPG o PNG · hasta 20 MB</p>
        )}
      </div>
      {errorArchivo && (
        <p className={c.mensajeError} role="alert">
          {errorArchivo}
        </p>
      )}
      {errorSubida && (
        <p className={c.mensajeError} role="alert">
          {errorSubida}
        </p>
      )}
      {duda && !noHaLlegado && (
        <AvisoEnDuda enCamino={alta.enCamino} alComprobar={comprobar}>
          {laCarta.textoDeDuda(duda)}
        </AvisoEnDuda>
      )}
      <div className={c.acciones}>
        <Boton ancho disabled={!archivo} cargando={subiendo} onClick={subir}>
          {SUBIR}
        </Boton>
        <Boton ancho variante="fantasma" disabled={subiendo} onClick={alCapturarAMano}>
          Prefiero capturarla a mano
        </Boton>
      </div>
    </section>
  );
}
