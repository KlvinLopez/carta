import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type FocusEvent } from 'react';

import { Boton, Chip } from '../../compartido/componentes';
import { HojaInferior } from '../../compartido/componentes/HojaInferior';
import { AvisosDeAlergenos } from '../menu/AvisosDeAlergenos';
import { contradicciones, queLoNombran, type Contradiccion } from '../menu/loEscrito';
import { useBotonesFijos } from '../menu/useBotonesFijos';
import { useToquePegado } from '../menu/useToquePegado';
import c from './Alta.module.css';
import {
  contarPlatillos,
  leerPrecio,
  operaciones,
  preciosPorRevisar,
  validar,
  type Borrador,
  type CategoriaBorrador,
  type PlatilloBorrador,
  type Problema,
} from './borrador';
import { AreaTexto, Campo } from './Campo';
import { confirmarPendiente, EditorChips, SIN_PENDIENTE, type Pendiente } from './EditorChips';
import { encendida } from './propuestas';
import { TOPES } from './tipos';

const ALERGENOS_COMUNES = ['gluten', 'lacteos', 'huevo', 'cacahuate', 'frutos_secos', 'soya', 'pescado', 'mariscos'];
const ETIQUETAS_COMUNES = ['vegetariano', 'vegano', 'picante', 'sin_gluten'];
/** Con más platillos que esto sólo la primera categoría arranca abierta: montar cientos de filas a la vez pesa. */
const PLATILLOS_PARA_COLAPSAR = 40;
const SIN_PROBLEMAS: Problema[] = [];
const CAMPOS_CHIPS = ['alergenos', 'etiquetas'] as const;
type CampoChips = (typeof CAMPOS_CHIPS)[number];
const llaveChips = (clave: string, campo: CampoChips) => `${clave}:${campo}`;

/** La de siempre del renglón (`EditorPlatillo.tsx`). */
const AYUDA_QUE_LLEVA =
  'Opcional. Te lo recomendamos en moles, salsas y empanizados. Pon lo que siempre lleva y tu descripción no dice, como la almendra del mole. Si no estás seguro de algo, no lo pongas.';

/** Las marcas del panel que el dueño tiene que ver: las de la carta ya las dice el aviso de arriba. */
const marcasPorVer = (p: PlatilloBorrador): string[] => p.puestas.filter((x) => !x.deLaCarta).map((x) => x.alergeno);

/** Las palabras de un platillo que nombran un alérgeno, las que su aviso enseña. */
const palabrasDe = (p: PlatilloBorrador) => (alergeno: string) => queLoNombran(p.leido, alergeno);

/** Qué avisos tiene un platillo y qué dicen: si cambia, sus botones se mueven, hacen otra cosa o contestan por otra palabra. */
function loQueAvisa(p: PlatilloBorrador, choques: Contradiccion[]): unknown[] {
  const conChoque = (alergeno: string) => choques.some((x) => x.alergeno === alergeno);
  return [
    p.puestas.filter((x) => !x.deLaCarta || conChoque(x.alergeno)).map((x) => [x.alergeno, x.palabras]),
    choques.map((x) => [x, palabrasDe(p)(x.alergeno)]),
  ];
}

const estaALaVista = (el: HTMLElement | null): boolean => {
  const caja = el?.getBoundingClientRect();
  return caja !== undefined && caja.top >= 0 && caja.bottom <= window.innerHeight;
};

/** Lo que el dueño contesta de un alérgeno, en la fila y encima de «Continuar». */
interface Respuestas {
  pegado: () => boolean;
  onNoLoLleva: (clave: string, alergeno: string) => void;
  onEscoger: (clave: string, choque: Contradiccion, lleva: boolean) => void;
}

/** Cuántas veces se ha renderizado una fila: la prueba comprueba que teclear no repinta la tabla entera. */
export const instrumentacion = { filas: 0 };

function BotonesFila({
  nombre,
  alSubir,
  alBajar,
  alQuitar,
  primero,
  ultimo,
}: {
  nombre: string;
  alSubir: () => void;
  alBajar: () => void;
  alQuitar: () => void;
  primero: boolean;
  ultimo: boolean;
}) {
  return (
    <div className={c.herramientas}>
      <button type="button" className={c.herramienta} onClick={alSubir} disabled={primero} aria-label={`Subir ${nombre}`}>
        <span aria-hidden="true">↑</span>
      </button>
      <button type="button" className={c.herramienta} onClick={alBajar} disabled={ultimo} aria-label={`Bajar ${nombre}`}>
        <span aria-hidden="true">↓</span>
      </button>
      <button type="button" className={`${c.herramienta} ${c.peligro}`} onClick={alQuitar} aria-label={`Quitar ${nombre}`}>
        <span aria-hidden="true">✕</span>
      </button>
    </div>
  );
}

/** Una palabra de la lista por la que se pregunta: un toque la pone en «¿Qué lleva?» y otro la quita. */
function Ficha({ palabra, puesta, alTocar }: { palabra: string; puesta: boolean; alTocar: () => void }) {
  // El segundo toque de un doble toque la apagaría sin que nadie lo quisiera.
  const pegado = useToquePegado(String(puesta));
  return (
    <Chip activo={puesta} onClick={() => !pegado() && alTocar()}>
      {palabra}
    </Chip>
  );
}

/** «¿Qué lleva?» y, debajo, lo que se le pregunta porque lo supuso el modelo (AC-47.16). Ningún botón las toca todas. */
function QueLleva({
  platillo,
  de,
  error,
  onCambiar,
  onFicha,
}: {
  platillo: PlatilloBorrador;
  de: string;
  error: string | null;
  onCambiar: PropsFila['onCambiar'];
  onFicha: PropsFila['onFicha'];
}) {
  // En cada platillo a la vez alargaría la tabla: sale al entrar en el renglón. Y ya no se va: al irse subirían las fichas, justo
  // cuando el dedo va a una.
  const [conAyuda, setConAyuda] = useState(false);
  const idPregunta = useId();
  const { clave, fichas, queLleva } = platillo;
  return (
    <div className={c.queLleva}>
      <AreaTexto
        etiqueta="¿Qué lleva?"
        ayuda={conAyuda ? AYUDA_QUE_LLEVA : undefined}
        rows={2}
        value={queLleva}
        onFocus={() => setConAyuda(true)}
        onChange={(ev) => onCambiar(clave, { queLleva: ev.target.value })}
        error={error}
      />
      {fichas.length > 0 && (
        <div className={c.propuestas} role="group" aria-label={`¿Lleva algo de esto? ${de}`} aria-describedby={idPregunta}>
          <p id={idPregunta} className={c.ayuda}>
            ¿Lleva algo de esto? Lo suponemos nosotros, no salió de tu carta. Toca sólo lo que sí lleva.
          </p>
          <div className={c.fichas}>
            {fichas.map((palabra) => (
              <Ficha key={palabra} palabra={palabra} puesta={encendida(queLleva, palabra)} alTocar={() => onFicha(clave, palabra)} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

interface PropsFila extends Respuestas {
  platillo: PlatilloBorrador;
  indice: number;
  total: number;
  problemas: Problema[];
  idBase: string;
  alergenoEscrito: Pendiente;
  etiquetaEscrita: Pendiente;
  onEscribir: (clave: string, campo: CampoChips, pendiente: Pendiente) => void;
  onCambiar: (clave: string, cambios: Partial<PlatilloBorrador>) => void;
  onAlergenos: (clave: string, alergenos: string[], escritas?: string[]) => void;
  onFicha: (clave: string, palabra: string) => void;
  onSalirDeUnCampo: (clave: string) => void;
  /** Los avisos de esta fila cambiaron: dice si quedaron a la vista. */
  onAvisos: (platillo: PlatilloBorrador, aLaVista: boolean) => void;
  onMover: (clave: string, delta: -1 | 1) => void;
  onQuitar: (clave: string) => void;
}

/** «Esquites con tuétano» o «el platillo 2 de Entradas». */
function comoSeLlama(p: PlatilloBorrador, j: number, categoria: CategoriaBorrador, i: number): string {
  const nombre = p.nombre.trim();
  return nombre ? `«${nombre}»` : `el platillo ${j + 1} de ${categoria.nombre.trim() || `la categoría ${i + 1}`}`;
}

function mismosProblemas(a: Problema[], b: Problema[]): boolean {
  return a === b || (a.length === b.length && a.every((p, i) => p.campo === b[i]!.campo && p.mensaje === b[i]!.mensaje));
}

const FilaPlatillo = memo(function FilaPlatillo({
  platillo,
  indice,
  total,
  problemas,
  idBase,
  alergenoEscrito,
  etiquetaEscrita,
  onEscribir,
  onCambiar,
  onAlergenos,
  onFicha,
  onSalirDeUnCampo,
  onAvisos,
  pegado,
  onNoLoLleva,
  onEscoger,
  onMover,
  onQuitar,
}: PropsFila) {
  instrumentacion.filas += 1;
  const nombreVisible = platillo.nombre.trim() || `platillo ${indice + 1}`;
  const errorDe = (campo: Problema['campo']) => problemas.find((p) => p.campo === campo)?.mensaje ?? null;
  const dudoso = !platillo.precioRevisado;
  const cero = platillo.precio.trim() !== '' && leerPrecio(platillo.precio) === 0;
  const clave = platillo.clave;
  const refAvisos = useRef<HTMLUListElement>(null);
  useEffect(() => {
    onAvisos(platillo, estaALaVista(refAvisos.current));
  }, [platillo, onAvisos]);
  function alSalir(evento: FocusEvent<HTMLElement>) {
    if (evento.target.matches('input, textarea')) onSalirDeUnCampo(clave);
  }
  return (
    <li className={[c.platillo, dudoso ? c.platilloDudoso : ''].filter(Boolean).join(' ')} onBlur={alSalir}>
      <div className={c.platilloCabecera}>
        <Campo
          etiqueta="Platillo"
          value={platillo.nombre}
          onChange={(ev) => onCambiar(clave, { nombre: ev.target.value })}
          error={errorDe('nombre')}
        />
        <div className={c.precioBloque}>
          <Campo
            etiqueta="Precio"
            value={platillo.precio}
            inputMode="decimal"
            autoComplete="off"
            maxLength={12}
            onChange={(ev) => onCambiar(clave, { precio: ev.target.value, precioRevisado: true })}
            error={errorDe('precio')}
          />
        </div>
      </div>
      {dudoso && (
        <div className={c.avisoPrecio} role="note">
          <span>
            {leerPrecio(platillo.precio) === null
              ? 'No pudimos leer este precio. Escríbelo tú.'
              : cero
                ? 'Este precio es $0. ¿Es correcto?'
                : 'No estamos seguros de este precio. Compáralo con tu carta.'}
          </span>
          {leerPrecio(platillo.precio) !== null && (
            <button
              type="button"
              className={c.botonSecundarioChico}
              onClick={() => onCambiar(clave, { precioRevisado: true })}
              aria-label={`Está bien el precio de ${nombreVisible}`}
            >
              Está bien
            </button>
          )}
        </div>
      )}
      {platillo.variantes.length > 0 && (
        <div className={c.variantesLista}>
          {platillo.variantes.map((v) => (
            <div key={v.clave} className={c.varianteFila}>
              <Campo
                etiqueta="Variante"
                value={v.nombre}
                onChange={(ev) =>
                  onCambiar(clave, {
                    variantes: platillo.variantes.map((x) => (x.clave === v.clave ? { ...x, nombre: ev.target.value } : x)),
                  })
                }
              />
              <Campo
                etiqueta="Precio de la variante"
                value={v.precio}
                inputMode="decimal"
                autoComplete="off"
                maxLength={12}
                onChange={(ev) =>
                  onCambiar(clave, {
                    variantes: platillo.variantes.map((x) => (x.clave === v.clave ? { ...x, precio: ev.target.value } : x)),
                  })
                }
              />
            </div>
          ))}
          {errorDe('variante') && (
            <p className={c.mensajeError} role="alert">
              {errorDe('variante')}
            </p>
          )}
        </div>
      )}
      <AreaTexto
        etiqueta="Descripción"
        rows={2}
        value={platillo.descripcion}
        onChange={(ev) => onCambiar(clave, { descripcion: ev.target.value })}
        error={errorDe('descripcion')}
      />
      <QueLleva platillo={platillo} de={nombreVisible} error={errorDe('queLleva')} onCambiar={onCambiar} onFicha={onFicha} />
      <div className={c.chipsPar}>
        <EditorChips
          etiqueta="Alérgenos"
          tono="alergeno"
          valores={platillo.alergenos}
          sugerencias={ALERGENOS_COMUNES}
          alCambiar={(alergenos, escritas) => onAlergenos(clave, alergenos, escritas)}
          pendiente={alergenoEscrito}
          alEscribir={(p) => onEscribir(clave, 'alergenos', p)}
          idCampo={`${idBase}-${llaveChips(clave, 'alergenos')}`}
        />
        <EditorChips
          etiqueta="Etiquetas"
          tono="etiqueta"
          valores={platillo.etiquetas}
          sugerencias={ETIQUETAS_COMUNES}
          alCambiar={(etiquetas) => onCambiar(clave, { etiquetas })}
          pendiente={etiquetaEscrita}
          alEscribir={(p) => onEscribir(clave, 'etiquetas', p)}
          idCampo={`${idBase}-${llaveChips(clave, 'etiquetas')}`}
        />
      </div>
      {errorDe('alergenos') && (
        <p className={c.mensajeError} role="alert">
          {errorDe('alergenos')}
        </p>
      )}
      <AvisosDeAlergenos
        puestas={platillo.puestas}
        choques={contradicciones(platillo.alergenos, platillo.etiquetas)}
        palabras={palabrasDe(platillo)}
        de={nombreVisible}
        pegado={pegado}
        alNoLoLleva={(alergeno) => onNoLoLleva(clave, alergeno)}
        alEscoger={(x, lleva) => onEscoger(clave, x, lleva)}
        refLista={refAvisos}
      />
      <BotonesFila
        nombre={nombreVisible}
        primero={indice === 0}
        ultimo={indice === total - 1}
        alSubir={() => onMover(clave, -1)}
        alBajar={() => onMover(clave, 1)}
        alQuitar={() => onQuitar(clave)}
      />
    </li>
  );
}, (a, b) =>
  a.platillo === b.platillo &&
  a.indice === b.indice &&
  a.total === b.total &&
  mismosProblemas(a.problemas, b.problemas) &&
  a.idBase === b.idBase &&
  a.alergenoEscrito === b.alergenoEscrito &&
  a.etiquetaEscrita === b.etiquetaEscrita &&
  a.onEscribir === b.onEscribir &&
  a.onCambiar === b.onCambiar &&
  a.onAlergenos === b.onAlergenos &&
  a.onFicha === b.onFicha &&
  a.onSalirDeUnCampo === b.onSalirDeUnCampo &&
  a.onAvisos === b.onAvisos &&
  a.pegado === b.pegado &&
  a.onNoLoLleva === b.onNoLoLleva &&
  a.onEscoger === b.onEscoger &&
  a.onMover === b.onMover &&
  a.onQuitar === b.onQuitar,
);

/**
 * Paso 3 · Revisa: tabla editable por categoría. Nada se crea hasta el paso siguiente (AC-25.3).
 *
 * Los alérgenos que la carta nombra ya vienen marcados y lo dice un solo aviso arriba (AC-47.8); lo que se marca al editar sale en
 * su fila. **No se avanza con una marca que el dueño no ha visto** (AC-47.20) **ni con algo que se contradice** (AC-47.11): eso
 * sale otra vez encima de «Continuar», porque su fila puede estar muy arriba, sin mover el botón de debajo del dedo.
 */
export default function PasoRevision({
  borrador,
  alCambiar,
  alContinuar,
}: {
  borrador: Borrador;
  /** Recibe una función `borrador → borrador`: así las filas no dependen del borrador entero y pueden memorizarse. */
  alCambiar: (cambio: (borrador: Borrador) => Borrador) => void;
  alContinuar: () => void;
}) {
  const [quitando, setQuitando] = useState<CategoriaBorrador | null>(null);
  const [intentoAvanzar, setIntentoAvanzar] = useState(false);
  // Lo escrito sin «Agregar» vive aquí, por encima de las filas: ocultar una categoría las desmonta.
  const [escritos, setEscritos] = useState<ReadonlyMap<string, Pendiente>>(() => new Map());
  const onEscribir = useCallback(
    (clave: string, campo: CampoChips, pendiente: Pendiente) =>
      setEscritos((actual) => new Map(actual).set(llaveChips(clave, campo), pendiente)),
    [],
  );
  const conRechazo = (platillos: PlatilloBorrador[]) =>
    platillos.some((p) => CAMPOS_CHIPS.some((campo) => escritos.get(llaveChips(p.clave, campo))?.rechazado));
  const idBase = useId();
  // Un objeto nuevo en cada intento: se vuelve a llevar el foco aunque el campo sea el mismo.
  const [porEnfocar, setPorEnfocar] = useState<{ id: string } | null>(null);
  // En un efecto: la fila puede estar en una categoría que se acaba de abrir.
  useEffect(() => {
    if (porEnfocar) document.getElementById(porEnfocar.id)?.focus();
  }, [porEnfocar]);
  const [cerradas, setCerradas] = useState<Set<string>>(() =>
    contarPlatillos(borrador) > PLATILLOS_PARA_COLAPSAR ? new Set(borrador.categorias.slice(1).map((c) => c.clave)) : new Set(),
  );
  const problemas = useMemo(() => validar(borrador), [borrador]);
  const porClave = useMemo(() => {
    const mapa = new Map<string, Problema[]>();
    for (const p of problemas) mapa.set(p.clave, [...(mapa.get(p.clave) ?? []), p]);
    return mapa;
  }, [problemas]);
  const porRevisar = preciosPorRevisar(borrador);
  const total = contarPlatillos(borrador);
  const generales = porClave.get('') ?? SIN_PROBLEMAS;

  /** El último intento de seguir se detuvo: los platillos con marcas que nadie había visto. */
  const [detenido, setDetenido] = useState<{ claves: ReadonlySet<string>; conTeclado: boolean } | null>(null);
  const porDecidir = useMemo(
    () =>
      borrador.categorias.flatMap((categoria, i) =>
        categoria.platillos.flatMap((platillo, j) => {
          const choques = contradicciones(platillo.alergenos, platillo.etiquetas);
          if (choques.length === 0 && marcasPorVer(platillo).length === 0) return [];
          return [{ platillo, choques, nombre: comoSeLlama(platillo, j, categoria, i) }];
        }),
      ),
    [borrador],
  );
  const antesDeSeguir = detenido
    ? porDecidir.filter((x) => x.choques.length > 0 || detenido.claves.has(x.platillo.clave))
    : [];
  const avisos = JSON.stringify([
    porDecidir.map((x) => loQueAvisa(x.platillo, x.choques)),
    antesDeSeguir.map((x) => x.platillo.clave),
  ]);
  const pegado = useToquePegado(avisos);
  const { refBotones, fijar, tocados } = useBotonesFijos([avisos, detenido]);
  const refAntes = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!detenido?.conTeclado) return;
    refAntes.current?.focus({ preventScroll: true });
    refAntes.current?.scrollIntoView?.({ block: 'center' });
  }, [detenido]);
  /**
   * Las marcas de cada platillo que ya estuvieron a la vista, y cómo iban al empezar a tocar «Continuar». Al volver de confirmar
   * todas se vieron: sin eso no se había podido seguir.
   */
  const vistas = useRef<ReadonlyMap<string, string[]>>(
    new Map(porDecidir.map(({ platillo }) => [platillo.clave, marcasPorVer(platillo)])),
  );
  const vistasAlTocar = useRef(vistas.current);
  const onAvisos = useCallback((p: PlatilloBorrador, aLaVista: boolean) => {
    const marcas = marcasPorVer(p);
    const antes = vistas.current.get(p.clave) ?? [];
    if (marcas.length === 0 && antes.length === 0) return;
    vistas.current = new Map(vistas.current).set(p.clave, marcas.filter((m) => aLaVista || antes.includes(m)));
  }, []);

  // Callbacks estables: las filas memorizadas no se repintan al teclear en otra.
  const onCambiar = useCallback(
    (clave: string, cambios: Partial<PlatilloBorrador>) => alCambiar((b) => operaciones.editarPlatillo(b, clave, cambios)),
    [alCambiar],
  );
  const onMover = useCallback(
    (clave: string, delta: -1 | 1) => alCambiar((b) => operaciones.moverPlatillo(b, clave, delta)),
    [alCambiar],
  );
  const onQuitar = useCallback((clave: string) => alCambiar((b) => operaciones.quitarPlatillo(b, clave)), [alCambiar]);
  const onAlergenos = useCallback(
    (clave: string, alergenos: string[], escritas?: string[]) =>
      alCambiar((b) => operaciones.cambiarAlergenos(b, clave, alergenos, escritas)),
    [alCambiar],
  );
  const onSalirDeUnCampo = useCallback(
    (clave: string) => alCambiar((b) => operaciones.revisarAlergenos(b, clave)),
    [alCambiar],
  );
  const onFicha = useCallback(
    (clave: string, palabra: string) => alCambiar((b) => operaciones.tocarFicha(b, clave, palabra)),
    [alCambiar],
  );
  const onNoLoLleva = useCallback(
    (clave: string, alergeno: string) => alCambiar((b) => operaciones.noLoLleva(b, clave, alergeno)),
    [alCambiar],
  );
  const onEscoger = useCallback(
    (clave: string, x: Contradiccion, lleva: boolean) => alCambiar((b) => operaciones.escoger(b, clave, x, lleva)),
    [alCambiar],
  );

  // Al intentar avanzar con errores se abren las categorías que los tienen.
  useEffect(() => {
    if (!intentoAvanzar) return;
    setCerradas((actual) => {
      const siguiente = new Set(actual);
      for (const categoria of borrador.categorias) {
        const tiene = categoria.platillos.some((p) => porClave.has(p.clave)) || porClave.has(categoria.clave);
        if (tiene) siguiente.delete(categoria.clave);
      }
      return siguiente.size === actual.size ? actual : siguiente;
    });
  }, [intentoAvanzar, borrador.categorias, porClave]);

  /**
   * Vuelve chips lo que quedó escrito y marca lo que nombran los textos; dice en qué categorías algo no se pudo agregar y cuál es
   * el primer campo.
   */
  function agregarLoEscrito(): { siguiente: Borrador; rechazadas: Set<string>; primero: string | null } {
    let siguiente = borrador;
    const siguientes = new Map(escritos);
    const rechazadas = new Set<string>();
    let primero: string | null = null;
    for (const categoria of borrador.categorias) {
      for (const p of categoria.platillos) {
        for (const campo of CAMPOS_CHIPS) {
          const llave = llaveChips(p.clave, campo);
          const escrito = escritos.get(llave);
          if (!escrito?.texto) continue;
          const r = confirmarPendiente(p[campo], escrito);
          if (r.escritas.length > 0) {
            siguiente =
              campo === 'alergenos'
                ? operaciones.cambiarAlergenos(siguiente, p.clave, r.valores, r.escritas)
                : operaciones.editarPlatillo(siguiente, p.clave, { etiquetas: r.valores });
          }
          siguientes.set(llave, r.pendiente);
          if (r.pendiente.rechazado) {
            rechazadas.add(categoria.clave);
            primero ??= `${idBase}-${llave}`;
          }
        }
      }
    }
    siguiente = operaciones.revisarTodo(siguiente);
    setEscritos(siguientes);
    if (siguiente !== borrador) alCambiar(() => siguiente);
    return { siguiente, rechazadas, primero };
  }

  function continuar() {
    const conTeclado = !tocados();
    const yaVistas = conTeclado ? vistas.current : vistasAlTocar.current;
    const { siguiente, rechazadas, primero } = agregarLoEscrito();
    const porCorregir = siguiente === borrador ? problemas : validar(siguiente);
    const platillos = siguiente.categorias.flatMap((categoria) => categoria.platillos);
    const sinVer = platillos.filter((p) => marcasPorVer(p).some((m) => !yaVistas.get(p.clave)?.includes(m)));
    const seContradice = platillos.some((p) => contradicciones(p.alergenos, p.etiquetas).length > 0);
    const detener = pegado() || seContradice || sinVer.length > 0;
    if (detener) {
      if (!conTeclado) fijar();
      sinVer.forEach((p) => onAvisos(p, true)); // salen encima de «Continuar»
      setDetenido({ claves: new Set([...(detenido?.claves ?? []), ...sinVer.map((p) => p.clave)]), conTeclado });
    }
    if (primero) {
      setCerradas((actual) => new Set([...actual].filter((clave) => !rechazadas.has(clave))));
      setPorEnfocar({ id: primero });
    }
    if (porCorregir.length > 0) setIntentoAvanzar(true);
    if (porCorregir.length > 0 || primero || detener) return;
    alContinuar();
  }

  /** Cómo se llama cada platillo con algo que no entró, en el orden de la carta. */
  const sinAgregar = borrador.categorias.flatMap((categoria, i) =>
    categoria.platillos.flatMap((p, j) => {
      return conRechazo([p]) ? [comoSeLlama(p, j, categoria, i)] : [];
    }),
  );
  const otros = sinAgregar.length - 1;

  return (
    <section className={`${c.paso} ${c.revision}`} aria-labelledby="titulo-revision">
      <header className={c.encabezadoPaso}>
        <h2 id="titulo-revision" className={c.tituloPaso}>
          Revisa tu carta
        </h2>
        <p className={c.textoPaso}>
          Corrige lo que haga falta. {total} {total === 1 ? 'platillo' : 'platillos'}
          {porRevisar > 0 ? ` · ${porRevisar} ${porRevisar === 1 ? 'precio por revisar' : 'precios por revisar'}` : ''}
        </p>
      </header>

      {borrador.marcados > 0 && (
        <p className={c.aviso} role="note">
          {`Marcamos alérgenos en ${borrador.marcados} ${borrador.marcados === 1 ? 'platillo' : 'platillos'} por lo que dice tu carta. Lo que tu carta no dice, no lo sabemos.`}
        </p>
      )}
      {(borrador.avisos.length > 0 || borrador.notas.length > 0) && (
        <aside className={c.avisos} aria-label="Avisos de la lectura">
          {[...borrador.avisos, ...borrador.notas].map((a) => (
            <p key={a}>{a}</p>
          ))}
        </aside>
      )}

      {borrador.categorias.map((categoria, i) => {
        const delCategoria = porClave.get(categoria.clave) ?? SIN_PROBLEMAS;
        const cerrada = cerradas.has(categoria.clave);
        const nombre = categoria.nombre || `Categoría ${i + 1}`;
        return (
          <section key={categoria.clave} className={c.categoria} aria-label={nombre}>
            <div className={c.categoriaCabecera}>
              <Campo
                etiqueta="Categoría"
                value={categoria.nombre}
                onChange={(ev) => alCambiar((b) => operaciones.renombrarCategoria(b, categoria.clave, ev.target.value))}
                error={delCategoria.find((p) => p.campo === 'nombre')?.mensaje ?? null}
              />
              <BotonesFila
                nombre={categoria.nombre || `categoría ${i + 1}`}
                primero={i === 0}
                ultimo={i === borrador.categorias.length - 1}
                alSubir={() => alCambiar((b) => operaciones.moverCategoria(b, categoria.clave, -1))}
                alBajar={() => alCambiar((b) => operaciones.moverCategoria(b, categoria.clave, 1))}
                alQuitar={() =>
                  categoria.platillos.length === 0
                    ? alCambiar((b) => operaciones.quitarCategoria(b, categoria.clave))
                    : setQuitando(categoria)
                }
              />
            </div>
            {categoria.platillos.length > 0 && (
              <Boton
                variante="fantasma"
                compacto
                className={c.alternar}
                aria-expanded={!cerrada}
                onClick={() =>
                  setCerradas((actual) => {
                    const siguiente = new Set(actual);
                    if (siguiente.has(categoria.clave)) siguiente.delete(categoria.clave);
                    else siguiente.add(categoria.clave);
                    return siguiente;
                  })
                }
              >
                {cerrada
                  ? `Mostrar ${categoria.platillos.length} ${categoria.platillos.length === 1 ? 'platillo' : 'platillos'} de ${nombre}`
                  : `Ocultar los platillos de ${nombre}`}
              </Boton>
            )}
            {cerrada && (categoria.platillos.some((p) => porClave.has(p.clave)) || conRechazo(categoria.platillos)) && (
              <p className={c.problemasCategoria}>Hay platillos por corregir en esta categoría.</p>
            )}
            {categoria.platillos.length === 0 ? (
              <p className={c.ayuda}>Esta categoría no tiene platillos todavía.</p>
            ) : (
              !cerrada && (
                <ul className={c.platillos}>
                  {categoria.platillos.map((p, j) => (
                    <FilaPlatillo
                      key={p.clave}
                      platillo={p}
                      indice={j}
                      total={categoria.platillos.length}
                      problemas={porClave.get(p.clave) ?? SIN_PROBLEMAS}
                      idBase={idBase}
                      alergenoEscrito={escritos.get(llaveChips(p.clave, 'alergenos')) ?? SIN_PENDIENTE}
                      etiquetaEscrita={escritos.get(llaveChips(p.clave, 'etiquetas')) ?? SIN_PENDIENTE}
                      onEscribir={onEscribir}
                      onCambiar={onCambiar}
                      onAlergenos={onAlergenos}
                      onFicha={onFicha}
                      onSalirDeUnCampo={onSalirDeUnCampo}
                      onAvisos={onAvisos}
                      pegado={pegado}
                      onNoLoLleva={onNoLoLleva}
                      onEscoger={onEscoger}
                      onMover={onMover}
                      onQuitar={onQuitar}
                    />
                  ))}
                </ul>
              )
            )}
            <Boton
              variante="secundario"
              compacto
              disabled={categoria.platillos.length >= TOPES.platillosPorCategoria}
              onClick={() => {
                alCambiar((b) => operaciones.agregarPlatillo(b, categoria.clave));
                setCerradas((actual) => {
                  if (!actual.has(categoria.clave)) return actual;
                  const siguiente = new Set(actual);
                  siguiente.delete(categoria.clave);
                  return siguiente;
                });
              }}
            >
              Agregar platillo a {categoria.nombre.trim() || 'esta categoría'}
            </Boton>
          </section>
        );
      })}

      <Boton
        variante="secundario"
        disabled={borrador.categorias.length >= TOPES.categorias}
        onClick={() => alCambiar((b) => operaciones.agregarCategoria(b))}
      >
        Agregar categoría
      </Boton>

      {intentoAvanzar && problemas.length > 0 && (
        <div className={c.mensajeError} role="alert">
          <p>
            {`Antes de seguir, corrige ${problemas.length} ${problemas.length === 1 ? 'detalle' : 'detalles'}: los campos marcados en rojo.`}
          </p>
          {generales.map((g) => (
            <p key={g.mensaje}>{g.mensaje}</p>
          ))}
        </div>
      )}
      {sinAgregar.length > 0 && (
        <div className={c.mensajeError} role="alert">
          <p>
            {`En ${sinAgregar[0]} hay algo escrito en alérgenos o etiquetas que no se agregó: corrígelo o bórralo.`}
            {otros > 0 ? ` Pasa lo mismo en ${otros} ${otros === 1 ? 'platillo' : 'platillos'} más.` : ''}
          </p>
        </div>
      )}
      {antesDeSeguir.length > 0 && (
        <div ref={refAntes} tabIndex={-1} className={c.antesDeSeguir} role="group" aria-label="Antes de seguir">
          {antesDeSeguir.map(({ platillo, choques, nombre }) => (
            <div key={platillo.clave} className={c.antesDeSeguirPlatillo}>
              <p className={c.antesDeSeguirNombre}>{`En ${nombre}`}</p>
              <AvisosDeAlergenos
                puestas={platillo.puestas}
                choques={choques}
                palabras={palabrasDe(platillo)}
                de={nombre}
                pegado={pegado}
                alNoLoLleva={(alergeno) => onNoLoLleva(platillo.clave, alergeno)}
                alEscoger={(x, lleva) => onEscoger(platillo.clave, x, lleva)}
              />
            </div>
          ))}
          <p className={c.mensajeError} role="alert">
            {antesDeSeguir.some((x) => x.choques.length > 0)
              ? 'Todavía no seguimos: escoge arriba qué es cierto.'
              : 'Todavía no seguimos: mira lo que marcamos arriba y vuelve a tocar.'}
          </p>
        </div>
      )}
      <div
        ref={refBotones}
        className={c.acciones}
        onPointerDown={() => {
          vistasAlTocar.current = vistas.current;
          fijar();
        }}
      >
        <Boton ancho onClick={continuar}>
          Continuar
        </Boton>
      </div>

      <HojaInferior
        abierta={quitando !== null}
        onCerrar={() => setQuitando(null)}
        titulo={`¿Quitar «${quitando?.nombre.trim() || 'esta categoría'}»?`}
        descripcion={
          quitando
            ? `Se quitarán también sus ${quitando.platillos.length} ${quitando.platillos.length === 1 ? 'platillo' : 'platillos'} de este borrador.`
            : undefined
        }
      >
        <div className={c.acciones}>
          <Boton
            ancho
            onClick={() => {
              if (quitando) alCambiar((b) => operaciones.quitarCategoria(b, quitando.clave));
              setQuitando(null);
            }}
          >
            Sí, quitar
          </Boton>
          <Boton ancho variante="fantasma" onClick={() => setQuitando(null)}>
            Conservar
          </Boton>
        </div>
      </HojaInferior>
    </section>
  );
}
