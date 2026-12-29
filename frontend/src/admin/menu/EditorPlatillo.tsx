import { lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type FormEvent } from 'react';

import { opcionesDe } from '../../compartido/alergenos/opciones';
import { Boton } from '../../compartido/componentes';
import { HojaInferior } from '../../compartido/componentes/HojaInferior';
import { ErrorApi } from '../../compartido/http';
import { fraseDeSobran, letrasQueSobran } from '../../compartido/letras';
import { leerPrecio } from '../alta/borrador';
import { AreaTexto, Campo } from '../alta/Campo';
import { confirmarPendiente, EditorChips, SIN_PENDIENTE } from '../alta/EditorChips';
import { AvisosDeAlergenos } from './AvisosDeAlergenos';
import { nombreGuardado, textoGuardado } from './comoLoGuarda';
import {
  cambiarAlergenos,
  contradicciones,
  esDelDueno,
  loEscrito,
  loQueDice,
  loQueTieneDeMas,
  mismasRespuestas,
  quedaElAlergeno,
  quedaLaEtiqueta,
  queLoNombran,
  quito,
  respuestasPorGuardar,
  revisar,
  siDiceLoMismo,
  sinLugar,
  type Completo,
  type Cosas,
  type Marcas,
  type Textos,
} from './loEscrito';
import { SIN_SABER, YA_ESTA } from './loQueSeManda';
import { noConoceElRenglon } from './marchaAtras';
import c from './Menu.module.css';
import alta from '../alta/Alta.module.css';
import { Miniatura } from './Miniatura';
import { TOPES_MENU, type Categoria, type Platillo } from './tipos';
import { useBotonesFijos } from './useBotonesFijos';
import { useToquePegado } from './useToquePegado';

// El recorte y la guía sólo se descargan al tocar «Agregar foto».
const PasoFoto = lazy(() => import('./PasoFoto'));

const ALERGENOS_COMUNES = ['gluten', 'lacteos', 'huevo', 'cacahuate', 'frutos_secos', 'soya', 'pescado', 'mariscos'];
const ETIQUETAS_COMUNES = ['vegetariano', 'vegano', 'picante', 'sin_gluten'];

type Campos = 'nombre' | 'descripcion' | 'queLleva' | 'precio' | 'categoria';
type Errores = Partial<Record<Campos | 'general', string>>;

const CAMPO_DE_API: Record<string, Campos> = {
  nombre: 'nombre',
  descripcion: 'descripcion',
  que_lleva: 'queLleva',
  precio: 'precio',
  categoria_id: 'categoria',
};

type CamposDeTexto = 'nombre' | 'descripcion' | 'queLleva';

function loQueSobra(campo: CamposDeTexto, texto: string): string | null {
  const sobran = letrasQueSobran(texto, TOPES_MENU[campo]);
  return sobran > 0 ? fraseDeSobran(TOPES_MENU[campo], sobran) : null;
}

/** Pone cada error del servidor junto a su campo (`body.precio` → Precio); el resto, arriba de los botones. */
export function erroresDeApi(error: unknown): Errores {
  if (!(error instanceof ErrorApi)) return { general: 'No pudimos guardar el platillo. Inténtalo de nuevo.' };
  if (error.estado === 409) return { nombre: error.message };
  if (error.estado === 422) {
    const lista = (error.detalles as { errores?: { campo?: unknown; mensaje?: unknown; tipo?: unknown }[] }).errores;
    const resultado: Errores = {};
    for (const item of Array.isArray(lista) ? lista : []) {
      const campo = typeof item.campo === 'string' ? CAMPO_DE_API[item.campo.split('.').pop() ?? ''] : undefined;
      const mensaje = noConoceElRenglon(item)
        ? 'Por ahora no podemos guardar este renglón. Déjalo como estaba para guardar lo demás.'
        : typeof item.mensaje === 'string' && item.mensaje
          ? item.mensaje
          : error.message;
      if (campo && !resultado[campo]) resultado[campo] = mensaje;
    }
    return Object.keys(resultado).length > 0 ? resultado : { general: error.message };
  }
  return { general: error.message };
}

const mismos = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Editor de platillo en hoja inferior (US-16): nombre, descripción, «¿Qué lleva?» (US-47), precio, categoría, la foto, alérgenos y
 * etiquetas (los chips del asistente de alta). `platillo = null` crea uno nuevo. El precio se
 * teclea como texto y se valida aquí y en el servidor; nunca viaja otra cosa que lo que escribe el operador.
 *
 * Al salir de un campo marca los alérgenos que el texto nombra (Spec 009; las reglas, en `loEscrito.ts`). Los chips y sus
 * avisos van al final, encima de «Guardar»: lo que el panel marcó se ve antes de tocarlo. **Un toque no guarda una marca que no estaba a
 * la vista cuando empezó** (AC-47.20), ni lo que se contradice (AC-47.11).
 */
export function EditorPlatillo({
  platillo,
  categorias,
  categoriaInicial,
  alGuardar,
  alSubirFoto,
  alQuitarFoto,
  alCerrar,
}: {
  platillo: Platillo | null;
  categorias: Categoria[];
  categoriaInicial: string | null;
  /**
   * Lo que enseña la hoja, entero. `abierto` es el platillo como estaba al abrirla, y `puesto`, lo que la persona puso a mano en las
   * listas. Si no hay nada que mandar, termina bien sin mandar nada.
   */
  alGuardar: (completo: Completo, abierto: Platillo | null, puesto: Cosas) => Promise<void>;
  alSubirFoto: (archivo: Blob, nombre: string) => Promise<void>;
  alQuitarFoto: () => Promise<void>;
  alCerrar: () => void;
}) {
  const idCategoria = useId();
  const idAlergenos = useId();
  const idEtiquetas = useId();
  // El platillo como se abrió. `platillo` cambia al subir o quitar la foto y trae lo que otra persona haya escrito:
  // comparar contra él mandaría los valores viejos como si fueran un cambio de ésta. Es una copia: así se sabe qué mandó esta hoja.
  const [abierto] = useState(() => platillo && { ...platillo });
  const [vista, setVista] = useState<'datos' | 'foto' | 'descartar'>('datos');
  const [nombre, setNombre] = useState(platillo?.nombre ?? '');
  const [descripcion, setDescripcion] = useState(platillo?.descripcion ?? '');
  const [precio, setPrecio] = useState(platillo ? String(platillo.precio).replace('.', ',') : '');
  const [categoria, setCategoria] = useState(platillo ? (platillo.categoria_id ?? '') : (categoriaInicial ?? ''));
  const [marcas, setMarcas] = useState<Marcas>({
    alergenos: platillo?.alergenos ?? [],
    puestas: [],
    noLoLleva: platillo?.no_lo_lleva ?? [],
    queLleva: platillo?.que_lleva ?? '',
  });
  const queLleva = marcas.queLleva ?? '';
  const [etiquetas, setEtiquetas] = useState<string[]>(platillo?.etiquetas ?? []);
  // Lo escrito sin «Agregar» vive aquí, por encima de `vista`: ir a la foto o a «¿Descartar?» desmonta el formulario.
  const [alergenoEscrito, setAlergenoEscrito] = useState(SIN_PENDIENTE);
  const [etiquetaEscrita, setEtiquetaEscrita] = useState(SIN_PENDIENTE);
  const [errores, setErrores] = useState<Errores>({});
  const [guardando, setGuardando] = useState(false);
  /** Lo que ya se mandó desde esta hoja quizá se guardó. */
  const [enDuda, setEnDuda] = useState(false);
  /** Cuántas veces se dijo que ya hay uno así en la carta: el siguiente toque agrega otro, así que no cuenta si llega pegado. */
  const [yaEsta, setYaEsta] = useState(0);
  const pegadoAlYaEsta = useToquePegado(String(yaEsta));

  // Los campos no llevan `maxLength`: cortaría sin decirlo lo que se pega, y con ello un alérgeno. Se dice cuánto sobra al
  // dejar el campo o al guardar; desde ahí la cuenta sigue a lo que se borra.
  const largos: Record<CamposDeTexto, string | null> = {
    nombre: loQueSobra('nombre', nombre),
    descripcion: loQueSobra('descripcion', descripcion),
    queLleva: loQueSobra('queLleva', queLleva),
  };
  const [avisados, setAvisados] = useState<CamposDeTexto[]>([]);
  const avisarLoQueSobra = () => setAvisados((Object.keys(largos) as CamposDeTexto[]).filter((campo) => largos[campo]));
  const errorDe = (campo: CamposDeTexto) => (avisados.includes(campo) ? largos[campo] : null) ?? errores[campo];

  const textos = [nombre, descripcion];
  /** Lo escrito la última vez que se leyó (al abrir, al dejar un campo, al contestar): de ahí salen las palabras de los avisos. */
  const [leido, setLeido] = useState<Textos>(loEscrito(textos, marcas));
  function poner(m: Marcas) {
    setMarcas(m);
    setLeido(loEscrito(textos, m));
  }
  /**
   * Lo que la persona puso a mano en las listas, también lo que ya estaba: si otra pantalla lo quitó, al guardar vuelve. Lo que marca el
   * panel solo no entra aquí.
   */
  const puesto = useRef(new Set<string>());
  const enListas = (m: Marcas, e: string[]) => ({ alergenos: m.alergenos, etiquetas: e, no_lo_lleva: respuestasPorGuardar(m) });
  /** `antes`: las marcas justo antes de lo que hizo la persona. `dichas`: lo que dijo que va, también si ya estaba. */
  function apuntar(antes: Marcas, m: Marcas, e: string[] = etiquetas, dichas: string[] = []) {
    for (const x of [...loQueTieneDeMas(enListas(m, e), enListas(antes, etiquetas)), ...dichas]) puesto.current.add(x);
    for (const x of antes.alergenos.filter((a) => !m.alergenos.includes(a)).flatMap(loQueDice)) puesto.current.add(quito(x));
  }
  const deAlergenos = (claves: string[]) => claves.map((x) => `alergenos ${x}`);
  const deEtiquetas = (claves: string[]) => claves.map((x) => `etiquetas ${x}`);
  /** «No lo lleva» o «Es vegano». Si el toque sólo enseñó otras palabras (`siDiceLoMismo`), no contestó nada. */
  function negar(alergeno: string, responder: (m: Marcas) => Marcas) {
    const m = siDiceLoMismo(marcas, alergeno, textos, leido, responder);
    apuntar(revisar(marcas, textos), m);
    poner(m);
  }
  const palabras = (alergeno: string) => queLoNombran(leido, alergeno);
  const choques = contradicciones(marcas.alergenos, etiquetas);
  /** El último intento de guardar se detuvo para enseñar los avisos. Un objeto por intento: se vuelve a llevar el foco. */
  const [detenido, setDetenido] = useState<{ conTeclado: boolean } | null>(null);
  /** Las marcas del panel que estaban en la pantalla al empezar a tocar los botones, o que ya se enseñaron al intentar guardar. */
  const vistas = useRef(new Set<string>());
  const refAvisos = useRef<HTMLUListElement>(null);
  // Qué avisos hay y qué dicen: cuando cambian, los botones se mueven, hacen otra cosa o contestan por otra palabra.
  const avisos = [...marcas.puestas.flatMap((p) => [p.alergeno, ...p.palabras]), ...choques.flatMap((x) => ['choque', x.alergeno, ...palabras(x.alergeno), ...x.etiquetas])].join(' ');
  const pegado = useToquePegado(avisos);

  const { refBotones, fijar, tocados } = useBotonesFijos([avisos, detenido]);
  // Con Enter desde un campo de arriba los avisos quedan fuera de la vista, o debajo del teclado del teléfono.
  useEffect(() => {
    if (!detenido?.conTeclado) return;
    refAvisos.current?.focus({ preventScroll: true });
    refAvisos.current?.scrollIntoView?.({ block: 'center' });
  }, [detenido]);

  /** Guardar se detuvo por lo que dice un campo, que puede estar muy arriba: el foco va al primero. Un objeto por intento. */
  const formulario = useRef<HTMLFormElement>(null);
  const [conErrores, setConErrores] = useState<object | null>(null);
  useLayoutEffect(() => {
    const campo = conErrores && formulario.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (!campo) return;
    campo.focus({ preventScroll: true });
    campo.scrollIntoView?.({ block: 'center' });
  }, [conErrores]);

  /** Al salir de un campo (AC-47.5). Mientras se escribe no aparece nada. */
  function alSalirDeUnCampo(evento: FocusEvent<HTMLFormElement>) {
    if (!evento.target.matches('input, textarea, select')) return;
    poner(revisar(marcas, textos));
    avisarLoQueSobra();
  }

  const nuevo = platillo === null;
  const contestoAlgo = !mismasRespuestas([...marcas.noLoLleva, ...(abierto?.no_lo_lleva ?? [])], abierto?.no_lo_lleva ?? []);
  // ¿Hay algo escrito que se perdería? Se compara con lo que se abrió (o con el formulario vacío).
  const sucio =
    nombre !== (abierto?.nombre ?? '') ||
    descripcion !== (abierto?.descripcion ?? '') ||
    queLleva !== (abierto?.que_lleva ?? '') ||
    precio !== (abierto ? String(abierto.precio).replace('.', ',') : '') ||
    categoria !== (abierto ? (abierto.categoria_id ?? '') : (categoriaInicial ?? '')) ||
    // Lo que marcó el panel no lo escribió nadie: no se pregunta por descartarlo.
    !mismos(marcas.alergenos.filter((a) => !marcas.puestas.some((p) => p.alergeno === a)), abierto?.alergenos ?? []) ||
    contestoAlgo ||
    !mismos(etiquetas, abierto?.etiquetas ?? []) ||
    alergenoEscrito.texto.trim() !== '' ||
    etiquetaEscrita.texto.trim() !== '';
  /** Escape, el fondo y «Cancelar»: con cambios sin guardar se pregunta antes de descartarlos. */
  function intentarCerrar() {
    if (sucio && vista !== 'descartar') setVista('descartar');
    else alCerrar();
  }
  const sinAgregar = [alergenoEscrito.rechazado && 'alérgenos', etiquetaEscrita.rechazado && 'etiquetas']
    .filter(Boolean)
    .join(' y ');
  const activas = categorias.filter((x) => x.activa || x.id === platillo?.categoria_id);

  async function enviar(evento: FormEvent) {
    evento.preventDefault();
    if (guardando || pegadoAlYaEsta()) return;
    const conAlergenos = confirmarPendiente(marcas.alergenos, alergenoEscrito);
    const conEtiquetas = confirmarPendiente(etiquetas, etiquetaEscrita);
    const revisadas = revisar(cambiarAlergenos(marcas, conAlergenos.valores, textos, conAlergenos.escritas), textos);
    for (const x of [...deAlergenos(conAlergenos.escritas), ...deEtiquetas(conEtiquetas.escritas)]) puesto.current.add(x);
    const estabaALaVista = revisadas.puestas.every((p) => vistas.current.has(p.alergeno));
    const conTeclado = !tocados();
    if (!conTeclado) fijar();
    poner(revisadas);
    setAlergenoEscrito(conAlergenos.pendiente);
    setEtiquetas(conEtiquetas.valores);
    setEtiquetaEscrita(conEtiquetas.pendiente);
    const problemas: Errores = {};
    const limpio = nombreGuardado(nombre);
    if (!limpio) problemas.nombre = 'Escribe el nombre del platillo.';
    const valor = leerPrecio(precio);
    if (valor === null) problemas.precio = 'Escribe un precio válido, por ejemplo 85 o 85,50 (puede ser 0).';
    setErrores(problemas);
    avisarLoQueSobra();
    const sinAgregarse = conAlergenos.pendiente.rechazado || conEtiquetas.pendiente.rechazado;
    if (Object.keys(problemas).length > 0 || valor === null || Object.values(largos).some(Boolean) || sinAgregarse) {
      setDetenido(null); // lo que lo detiene es otra cosa que las marcas
      return setConErrores({});
    }
    const seContradice = contradicciones(revisadas.alergenos, conEtiquetas.valores).length > 0;
    if (pegado() || seContradice || !estabaALaVista) {
      // Sólo aquí se dan por vistas: es lo que lleva los avisos a la pantalla. Con otro error, el foco va a otra parte.
      vistas.current = new Set(revisadas.puestas.map((p) => p.alergeno));
      return setDetenido({ conTeclado });
    }
    const falta = sinLugar(revisadas, textos);
    if (falta) return setErrores({ general: falta });
    setDetenido(null);

    const completo: Completo = {
      nombre: limpio,
      descripcion: textoGuardado(descripcion) || null,
      que_lleva: textoGuardado(revisadas.queLleva ?? '') || null,
      precio: valor,
      categoria_id: categoria || null,
      alergenos: revisadas.alergenos,
      etiquetas: conEtiquetas.valores,
      no_lo_lleva: respuestasPorGuardar(revisadas),
    };
    setGuardando(true);
    try {
      await alGuardar(completo, abierto, puesto.current);
      alCerrar();
    } catch (error) {
      const codigo = error instanceof ErrorApi ? error.codigo : '';
      if (codigo === SIN_SABER) setEnDuda(true);
      if (codigo === YA_ESTA) {
        setEnDuda(false);
        setYaEsta((n) => n + 1);
      }
      setErrores(erroresDeApi(error));
      setConErrores({});
    } finally {
      setGuardando(false);
    }
  }

  return (
    <HojaInferior
      abierta
      onCerrar={intentarCerrar}
      titulo={vista === 'descartar' ? '¿Descartar los cambios?' : vista === 'foto' ? 'Foto del platillo' : nuevo ? 'Nuevo platillo' : 'Editar platillo'}
      descripcion={
        vista === 'descartar'
          ? enDuda
            ? 'No sabemos si se guardó lo que ya mandaste. Lo que escribiste después no se ha guardado.'
            : 'Lo que escribiste no se ha guardado.'
          : vista === 'foto'
            ? undefined
            : nuevo
              ? 'Se agrega al final de su categoría.'
              : platillo.nombre
      }
    >
      {vista === 'descartar' ? (
        <div className={c.accionesFormulario}>
          <Boton ancho onClick={alCerrar}>
            Descartar
          </Boton>
          <Boton variante="fantasma" ancho onClick={() => setVista('datos')}>
            Seguir editando
          </Boton>
        </div>
      ) : vista === 'foto' && platillo ? (
        <Suspense fallback={<p className={c.ayudaFoto} role="status">Preparando la cámara…</p>}>
          <PasoFoto
            nombre={platillo.nombre}
            conFoto={platillo.imagen_tipo === 'foto'}
            alSubir={alSubirFoto}
            alQuitar={alQuitarFoto}
            alVolver={() => setVista('datos')}
          />
        </Suspense>
      ) : (
        <form ref={formulario} className={c.formulario} onSubmit={(ev) => void enviar(ev)} onBlur={alSalirDeUnCampo} noValidate>
          <Campo
            etiqueta="Nombre"
            value={nombre}
            onChange={(ev) => setNombre(ev.target.value)}
            error={errorDe('nombre')}
            autoComplete="off"
          />
          <AreaTexto
            etiqueta="Descripción"
            ayuda="Opcional. Lo que el comensal quiere saber antes de pedir."
            value={descripcion}
            onChange={(ev) => setDescripcion(ev.target.value)}
            error={errorDe('descripcion')}
            rows={3}
          />
          <AreaTexto
            etiqueta="¿Qué lleva?"
            ayuda="Opcional. Te lo recomendamos en moles, salsas y empanizados. Pon lo que siempre lleva y tu descripción no dice, como la almendra del mole. Si no estás seguro de algo, no lo pongas."
            value={queLleva}
            onChange={(ev) => setMarcas({ ...marcas, queLleva: ev.target.value })}
            error={errorDe('queLleva')}
            rows={2}
          />
          <Campo
            etiqueta="Precio"
            inputMode="decimal"
            value={precio}
            onChange={(ev) => setPrecio(ev.target.value)}
            error={errores.precio}
            placeholder="85,00"
            autoComplete="off"
          />
          <div className={alta.campo}>
            <label htmlFor={idCategoria} className={alta.etiqueta}>
              Categoría
            </label>
            <select
              id={idCategoria}
              className={[alta.entrada, c.selector].join(' ')}
              value={categoria}
              onChange={(ev) => setCategoria(ev.target.value)}
              aria-invalid={errores.categoria ? true : undefined}
            >
              <option value="">Sin categoría</option>
              {activas.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.nombre}
                </option>
              ))}
            </select>
            {errores.categoria && (
              <p className={alta.mensajeError} role="alert">
                {errores.categoria}
              </p>
            )}
          </div>
          <div className={c.bloqueFoto}>
            {platillo ? (
              <Miniatura platillo={platillo} grande />
            ) : (
              <span className={c.marcadorFoto} aria-hidden="true">
                +
              </span>
            )}
            <div className={c.textoFoto}>
              <span className={alta.etiqueta}>Foto</span>
              {platillo ? (
                <Boton type="button" variante="secundario" compacto onClick={() => setVista('foto')}>
                  {platillo.imagen_tipo === 'foto' ? 'Cambiar foto' : 'Agregar foto'}
                </Boton>
              ) : (
                <p className={alta.ayuda}>Podrás agregar la foto en cuanto guardes el platillo.</p>
              )}
            </div>
          </div>
          <EditorChips
            etiqueta="Alérgenos"
            valores={marcas.alergenos}
            sugerencias={ALERGENOS_COMUNES}
            alCambiar={(valores, escritas = []) => {
              const m = cambiarAlergenos(marcas, valores, textos, escritas);
              apuntar(marcas, m, etiquetas, deAlergenos(escritas));
              poner(m);
            }}
            pendiente={alergenoEscrito}
            alEscribir={setAlergenoEscrito}
            tono="alergeno"
            idCampo={idAlergenos}
          />
          <EditorChips
            etiqueta="Etiquetas"
            valores={etiquetas}
            sugerencias={ETIQUETAS_COMUNES}
            alCambiar={(valores, escritas = []) => {
              apuntar(marcas, marcas, valores, deEtiquetas(escritas));
              setEtiquetas(valores);
            }}
            pendiente={etiquetaEscrita}
            alEscribir={setEtiquetaEscrita}
            tono="etiqueta"
            idCampo={idEtiquetas}
          />
          <AvisosDeAlergenos
            puestas={marcas.puestas}
            choques={choques}
            palabras={palabras}
            pegado={pegado}
            alNoLoLleva={(alergeno) =>
              negar(alergeno, (m) => cambiarAlergenos(m, m.alergenos.filter((a) => a !== alergeno), textos))
            }
            alEscoger={(x, lleva) => {
              if (!lleva) return negar(x.alergeno, (m) => quedaLaEtiqueta(m, x.alergeno, textos));
              const m = esDelDueno(marcas, x.alergeno);
              apuntar(marcas, m, etiquetas, deAlergenos(m.alergenos.filter((a) => opcionesDe(a).includes(x.alergeno))));
              setEtiquetas(quedaElAlergeno(etiquetas, x));
              poner(m);
            }}
            refLista={refAvisos}
          />

          {errores.general && (
            <p className={alta.mensajeError} role="alert">
              {errores.general}
            </p>
          )}
          {sinAgregar && (
            <p className={alta.mensajeError} role="alert">
              No se guardó: revisa lo que escribiste en {sinAgregar}.
            </p>
          )}
          {detenido && avisos !== '' && (
            <p className={alta.mensajeError} role="alert">
              {choques.length > 0
                ? 'No se guardó: escoge arriba qué es cierto.'
                : 'Todavía no se guarda: mira lo que marcamos arriba y vuelve a tocar.'}
            </p>
          )}
          <div
            ref={refBotones}
            className={c.accionesFormulario}
            onPointerDown={() => {
              vistas.current = new Set(marcas.puestas.map((p) => p.alergeno));
              fijar();
            }}
          >
            <Boton type="submit" ancho cargando={guardando}>
              {nuevo ? 'Agregar platillo' : 'Guardar cambios'}
            </Boton>
            <Boton type="button" variante="fantasma" ancho onClick={intentarCerrar} disabled={guardando}>
              Cancelar
            </Boton>
          </div>
        </form>
      )}
    </HojaInferior>
  );
}
