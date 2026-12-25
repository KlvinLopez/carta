import { lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type FormEvent } from 'react';

import { Boton } from '../../compartido/componentes';
import { HojaInferior } from '../../compartido/componentes/HojaInferior';
import { ErrorApi } from '../../compartido/http';
import { leerPrecio } from '../alta/borrador';
import { TOPES } from '../alta/tipos';
import { AreaTexto, Campo } from '../alta/Campo';
import { confirmarPendiente, EditorChips, SIN_PENDIENTE } from '../alta/EditorChips';
import { AvisosDeAlergenos } from './AvisosDeAlergenos';
import {
  cambiarAlergenos,
  contradicciones,
  esDelDueno,
  mismasRespuestas,
  quedaElAlergeno,
  quedaLaEtiqueta,
  respuestasPorGuardar,
  revisar,
  sinResolver,
  type Marcas,
} from './loEscrito';
import c from './Menu.module.css';
import alta from '../alta/Alta.module.css';
import { nombreDeClave } from '../../comensal/menu/filtros';
import { Miniatura } from './Miniatura';
import { TOPES_MENU, type CambiosPlatillo, type Categoria, type Platillo, type PlatilloNuevo } from './tipos';
import { useToquePegado } from './useToquePegado';

// El recorte y la guía sólo se descargan al tocar «Agregar foto».
const PasoFoto = lazy(() => import('./PasoFoto'));

const ALERGENOS_COMUNES = ['gluten', 'lacteos', 'huevo', 'cacahuate', 'frutos_secos', 'soya', 'pescado', 'mariscos'];
const ETIQUETAS_COMUNES = ['vegetariano', 'vegano', 'picante', 'sin_gluten'];

type Campos = 'nombre' | 'descripcion' | 'precio' | 'categoria';
type Errores = Partial<Record<Campos | 'general', string>>;

const CAMPO_DE_API: Record<string, Campos> = {
  nombre: 'nombre',
  descripcion: 'descripcion',
  precio: 'precio',
  categoria_id: 'categoria',
};

/** Pone cada error del servidor junto a su campo (`body.precio` → Precio); el resto, arriba de los botones. */
export function erroresDeApi(error: unknown): Errores {
  if (!(error instanceof ErrorApi)) return { general: 'No pudimos guardar el platillo. Inténtalo de nuevo.' };
  if (error.estado === 409) return { nombre: error.message };
  if (error.estado === 422) {
    const lista = (error.detalles as { errores?: { campo?: unknown; mensaje?: unknown }[] }).errores;
    const resultado: Errores = {};
    for (const item of Array.isArray(lista) ? lista : []) {
      const campo = typeof item.campo === 'string' ? CAMPO_DE_API[item.campo.split('.').pop() ?? ''] : undefined;
      const mensaje = typeof item.mensaje === 'string' && item.mensaje ? item.mensaje : error.message;
      if (campo && !resultado[campo]) resultado[campo] = mensaje;
    }
    return Object.keys(resultado).length > 0 ? resultado : { general: error.message };
  }
  return { general: error.message };
}

const mismos = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Dónde estaban los botones al tocarlos, y hasta cuándo sirve: el toque de un teléfono sale del campo después de levantar el dedo. */
interface Ancla {
  arriba: number;
  hasta: number;
}
const ANCLA_MS = 1000;

/**
 * Editor de platillo en hoja inferior (US-16): nombre, descripción, precio, categoría, la foto, alérgenos y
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
  /** `abierto` es el platillo como estaba al abrir el editor. */
  alGuardar: (datos: PlatilloNuevo | CambiosPlatillo, abierto: Platillo | null) => Promise<void>;
  alSubirFoto: (archivo: Blob, nombre: string) => Promise<void>;
  alQuitarFoto: () => Promise<void>;
  alCerrar: () => void;
}) {
  const idCategoria = useId();
  const idAlergenos = useId();
  const idEtiquetas = useId();
  // El platillo como se abrió. `platillo` cambia al subir o quitar la foto y trae lo que otra persona haya escrito:
  // comparar contra él mandaría los valores viejos como si fueran un cambio de ésta.
  const [abierto] = useState(platillo);
  const [vista, setVista] = useState<'datos' | 'foto' | 'descartar'>('datos');
  const [nombre, setNombre] = useState(platillo?.nombre ?? '');
  const [descripcion, setDescripcion] = useState(platillo?.descripcion ?? '');
  const [precio, setPrecio] = useState(platillo ? String(platillo.precio).replace('.', ',') : '');
  const [categoria, setCategoria] = useState(platillo ? (platillo.categoria_id ?? '') : (categoriaInicial ?? ''));
  const [marcas, setMarcas] = useState<Marcas>({
    alergenos: platillo?.alergenos ?? [],
    puestas: [],
    noLoLleva: platillo?.no_lo_lleva ?? [],
  });
  const [etiquetas, setEtiquetas] = useState<string[]>(platillo?.etiquetas ?? []);
  // Lo escrito sin «Agregar» vive aquí, por encima de `vista`: ir a la foto o a «¿Descartar?» desmonta el formulario.
  const [alergenoEscrito, setAlergenoEscrito] = useState(SIN_PENDIENTE);
  const [etiquetaEscrita, setEtiquetaEscrita] = useState(SIN_PENDIENTE);
  const [errores, setErrores] = useState<Errores>({});
  const [guardando, setGuardando] = useState(false);

  const textos = [nombre, descripcion];
  const choques = contradicciones(marcas.alergenos, etiquetas);
  /** El último intento de guardar se detuvo para enseñar los avisos. Un objeto por intento: se vuelve a llevar el foco. */
  const [detenido, setDetenido] = useState<{ conTeclado: boolean } | null>(null);
  /** Las marcas del panel que estaban en la pantalla al empezar a tocar los botones, o que ya se enseñaron al intentar guardar. */
  const vistas = useRef(new Set<string>());
  const refBotones = useRef<HTMLDivElement>(null);
  const refAvisos = useRef<HTMLUListElement>(null);
  const ancla = useRef<Ancla | null>(null);
  // Qué avisos hay: cuando cambian, los botones se mueven o hacen otra cosa.
  const avisos = [...marcas.puestas.map((p) => p.alergeno), ...choques.flatMap((x) => ['choque', x.alergeno, ...x.etiquetas])].join(' ');
  const pegado = useToquePegado(avisos);

  function fijarBotones() {
    if (refBotones.current) ancla.current = { arriba: refBotones.current.getBoundingClientRect().top, hasta: performance.now() + ANCLA_MS };
  }
  // Los avisos entran encima de «Guardar»: se desplaza la hoja lo mismo, y el botón no se va de debajo del dedo.
  useLayoutEffect(() => {
    const botones = refBotones.current;
    if (!botones || !ancla.current || performance.now() > ancla.current.hasta) return;
    const movido = botones.getBoundingClientRect().top - ancla.current.arriba;
    for (let caja = botones.parentElement; movido !== 0 && caja; caja = caja.parentElement) {
      if (caja.scrollHeight > caja.clientHeight && getComputedStyle(caja).overflowY === 'auto') {
        caja.scrollTop += movido;
        break;
      }
    }
  }, [avisos, detenido]);
  // Con Enter desde un campo de arriba los avisos quedan fuera de la vista, o debajo del teclado del teléfono.
  useEffect(() => {
    if (!detenido?.conTeclado) return;
    refAvisos.current?.focus({ preventScroll: true });
    refAvisos.current?.scrollIntoView?.({ block: 'center' });
  }, [detenido]);

  /** Al salir de un campo (AC-47.5). Mientras se escribe no aparece nada. */
  function alSalirDeUnCampo(evento: FocusEvent<HTMLFormElement>) {
    if (evento.target.matches('input, textarea, select')) setMarcas(revisar(marcas, textos));
  }

  const nuevo = platillo === null;
  const contestoAlgo = !mismasRespuestas([...marcas.noLoLleva, ...(abierto?.no_lo_lleva ?? [])], abierto?.no_lo_lleva ?? []);
  // ¿Hay algo escrito que se perdería? Se compara con lo que se abrió (o con el formulario vacío).
  const sucio =
    nombre !== (abierto?.nombre ?? '') ||
    descripcion !== (abierto?.descripcion ?? '') ||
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
    if (guardando) return;
    const conAlergenos = confirmarPendiente(marcas.alergenos, alergenoEscrito);
    const conEtiquetas = confirmarPendiente(etiquetas, etiquetaEscrita);
    const revisadas = revisar(cambiarAlergenos(marcas, conAlergenos.valores, textos), textos);
    const estabaALaVista = revisadas.puestas.every((p) => vistas.current.has(p.alergeno));
    vistas.current = new Set(revisadas.puestas.map((p) => p.alergeno));
    const conTeclado = !ancla.current || performance.now() > ancla.current.hasta;
    fijarBotones();
    setMarcas(revisadas);
    setAlergenoEscrito(conAlergenos.pendiente);
    setEtiquetas(conEtiquetas.valores);
    setEtiquetaEscrita(conEtiquetas.pendiente);
    const porCorregir = conAlergenos.pendiente.rechazado ? idAlergenos : conEtiquetas.pendiente.rechazado ? idEtiquetas : null;
    if (porCorregir) document.getElementById(porCorregir)?.focus();
    const problemas: Errores = {};
    const limpio = nombre.trim();
    if (!limpio) problemas.nombre = 'Escribe el nombre del platillo.';
    else if ([...limpio].length > TOPES_MENU.nombre) problemas.nombre = `Máximo ${TOPES_MENU.nombre} letras.`;
    const valor = leerPrecio(precio);
    if (valor === null) problemas.precio = 'Escribe un precio válido, por ejemplo 85 o 85,50 (puede ser 0).';
    if ([...descripcion].length > TOPES_MENU.descripcion) problemas.descripcion = `Máximo ${TOPES_MENU.descripcion} letras.`;
    setErrores(problemas);
    if (Object.keys(problemas).length > 0 || valor === null) return;
    if (porCorregir) return;
    const seContradice = contradicciones(revisadas.alergenos, conEtiquetas.valores).length > 0;
    if (pegado() || seContradice || !estabaALaVista) return setDetenido({ conTeclado });
    const [sinLugar] = sinResolver(textos, revisadas.alergenos, revisadas.noLoLleva);
    if (sinLugar) {
      const cual = nombreDeClave(sinLugar.alergeno);
      return setErrores({ general: `Ya hay ${TOPES.sugeridos} alérgenos y falta marcar ${cual}: quita uno que no lleve.` });
    }
    setDetenido(null);

    const respuestas = respuestasPorGuardar(revisadas);
    const completo = {
      nombre: limpio,
      descripcion: descripcion.trim() || null,
      precio: valor,
      categoria_id: categoria || null,
      alergenos: revisadas.alergenos,
      etiquetas: conEtiquetas.valores,
    };
    let datos: PlatilloNuevo | CambiosPlatillo = respuestas.length > 0 ? { ...completo, no_lo_lleva: respuestas } : completo;
    if (abierto) {
      // Sólo viajan los campos que cambiaron: un PATCH nunca pisa lo que otro editó mientras tanto.
      const cambios: CambiosPlatillo = {};
      if (completo.nombre !== abierto.nombre) cambios.nombre = completo.nombre;
      if (completo.descripcion !== (abierto.descripcion ?? null)) cambios.descripcion = completo.descripcion;
      if (completo.precio !== Number(abierto.precio)) cambios.precio = completo.precio;
      if (completo.categoria_id !== (abierto.categoria_id ?? null)) cambios.categoria_id = completo.categoria_id;
      if (!mismos(completo.alergenos, abierto.alergenos)) cambios.alergenos = completo.alergenos;
      if (!mismos(completo.etiquetas, abierto.etiquetas)) cambios.etiquetas = completo.etiquetas;
      // Un servidor que no las manda tampoco las acepta (la versión anterior, tras una marcha atrás).
      if (abierto.no_lo_lleva && !mismasRespuestas(respuestas, abierto.no_lo_lleva)) cambios.no_lo_lleva = respuestas;
      if (Object.keys(cambios).length === 0) {
        alCerrar();
        return;
      }
      datos = cambios;
    }
    setGuardando(true);
    try {
      await alGuardar(datos, abierto);
      alCerrar();
    } catch (error) {
      setErrores(erroresDeApi(error));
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
          ? 'Lo que escribiste no se ha guardado.'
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
        <form className={c.formulario} onSubmit={(ev) => void enviar(ev)} onBlur={alSalirDeUnCampo} noValidate>
          <Campo
            etiqueta="Nombre"
            value={nombre}
            onChange={(ev) => setNombre(ev.target.value)}
            error={errores.nombre}
            maxLength={TOPES_MENU.nombre}
            autoComplete="off"
          />
          <AreaTexto
            etiqueta="Descripción"
            ayuda="Opcional. Lo que el comensal quiere saber antes de pedir."
            value={descripcion}
            onChange={(ev) => setDescripcion(ev.target.value)}
            error={errores.descripcion}
            maxLength={TOPES_MENU.descripcion}
            rows={3}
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
            alCambiar={(valores) => setMarcas(cambiarAlergenos(marcas, valores, textos))}
            pendiente={alergenoEscrito}
            alEscribir={setAlergenoEscrito}
            tono="alergeno"
            idCampo={idAlergenos}
          />
          <EditorChips
            etiqueta="Etiquetas"
            valores={etiquetas}
            sugerencias={ETIQUETAS_COMUNES}
            alCambiar={setEtiquetas}
            pendiente={etiquetaEscrita}
            alEscribir={setEtiquetaEscrita}
            tono="etiqueta"
            idCampo={idEtiquetas}
          />
          <AvisosDeAlergenos
            puestas={marcas.puestas}
            choques={choques}
            pegado={pegado}
            alNoLoLleva={(alergeno) =>
              setMarcas(cambiarAlergenos(marcas, marcas.alergenos.filter((a) => a !== alergeno), textos))
            }
            alEscoger={(x, lleva) => {
              if (lleva) setEtiquetas(quedaElAlergeno(etiquetas, x));
              setMarcas(lleva ? esDelDueno(marcas, x.alergeno) : quedaLaEtiqueta(marcas, x.alergeno, textos));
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
              fijarBotones();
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
