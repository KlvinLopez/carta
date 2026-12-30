import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';

import { nombreDeClave } from '../comensal/menu/filtros';
import { enUnaFrase } from '../comensal/platillo/queLleva';
import { HojaInferior, useEnfriamientoTrasCambio } from '../compartido/componentes';
import { ErrorApi, ESTADO_SIN_RED } from '../compartido/http';
import { apunta } from './conservarVista';
import { ESPERA_TRAS_MOVERSE_MS } from './Mesas';
import estilos from './Personal.module.css';
import type { PlatilloOp, ServicioOp } from './servicio';
import { ESPERA_ANTES_DE_DECIRLO_MS, sinRespuesta, textoDeFallo, textoDePorAclarar, type PorAclarar } from './textos';
import { useRepetirLectura } from './useRepetirLectura';

export const ESPERA_BUSQUEDA_MS = 250;

interface Props {
  servicio: ServicioOp;
  abierta: boolean;
  onCerrar: () => void;
  alNoAutorizado: (error?: unknown) => void;
}

type Disponible = Pick<PlatilloOp, 'disponible' | 'no_disponible_desde' | 'no_disponible_por'>;
/** Lo único que pinta un interruptor, conteste o falle: lo demás de la fila es de la carta y sale siempre de una búsqueda. */
const soloDisponible = ({ disponible, no_disponible_desde, no_disponible_por }: PlatilloOp): Disponible => ({ disponible, no_disponible_desde, no_disponible_por });

/** Los interruptores sin respuesta, por platillo. `salio` ordena: sólo una búsqueda que salga después dice cómo quedó. */
type SinRespuesta = ReadonlyMap<string, PorAclarar & { salio: number }>;
const NINGUNO: SinRespuesta = new Map();

function conLaBusqueda(antes: SinRespuesta, lista: readonly PlatilloOp[], salio: number): SinRespuesta {
  const quedan = new Map(antes);
  for (const [id, d] of antes) {
    if (d.salio > salio) continue;
    const p = lista.find((x) => x.id === id);
    if (p === undefined) quedan.set(id, d.como === 'leyendo' ? { ...d, como: 'sin_leer' } : d); // se buscó otra cosa
    else if (p.disponible === d.disponible) quedan.delete(id);
    else quedan.set(id, { ...d, como: 'no_quedo' });
  }
  return quedan;
}
const yaSeDice = (antes: SinRespuesta): SinRespuesta => new Map([...antes].map(([id, d]) => [id, d.como === 'leyendo' ? { ...d, como: 'sin_leer' } : d]));

/**
 * «Agotado»: búsqueda rápida con un interruptor por platillo (US-27). Optimista: un «no» lo regresa y, sin respuesta, el
 * interruptor no dice nada hasta que una búsqueda lea cómo quedó (T-4.142). Tocar el nombre abre ahí mismo sus alérgenos y
 * qué lleva (AC-47.19), con lo que trajo la búsqueda: lo que el dueño corrija con la hoja abierta sale al buscar otra cosa,
 * al volver a la página o al volver a abrirla. De la lista de antes no queda nada en esos dos casos.
 */
export function Agotado({ servicio, abierta, onCerrar, alNoAutorizado }: Props) {
  const [q, setQ] = useState('');
  const [platillos, setPlatillos] = useState<PlatilloOp[] | null>(null);
  /** Lo que se le respondió a la persona al tocar un interruptor: una búsqueda no lo quita ni lo sustituye. */
  const [rechazo, setRechazo] = useState<string | null>(null);
  const [porAclarar, setPorAclarar] = useState(NINGUNO);
  /** Lo último que se tocó de cada interruptor con una petición en camino: va una a la vez, y al contestar sale ésa. */
  const enviando = useRef(new Map<string, boolean>());
  const pedida = useRef(0);
  const enCamino = useRef(0);
  /** Ordena interruptores y búsquedas: lo marcado después de salir una búsqueda, o aún en camino, gana a lo que ella traiga. */
  const reloj = useRef(0);
  const marcados = useRef(new Map<string, { cambio: Disponible; hasta: number }>());
  /** Los platillos con su ficha abierta. Cada uno por su cuenta: cerrar otro al abrir éste lo movería bajo el dedo. */
  const [abiertos, setAbiertos] = useState<ReadonlySet<string>>(new Set());
  /** Cuántas veces se volvió a la página con la hoja abierta: cada una busca otra vez. */
  const [vuelta, setVuelta] = useState(0);
  // La búsqueda que falla se repite sola (T-4.96) con lo que diga el campo en ese momento. Con otra en camino no.
  const [fallo, anotar] = useRepetirLectura((signal) => (enCamino.current === 0 ? buscar(signal) : undefined));
  const buscar = useCallback(
    async (signal: AbortSignal) => {
      const mia = ++pedida.current;
      const salio = ++reloj.current;
      enCamino.current++;
      try {
        const lista = await servicio.platillos(q, signal);
        if (mia !== pedida.current || signal.aborted) return;
        setPlatillos(
          lista.map((p) => {
            const marcado = marcados.current.get(p.id);
            return marcado && marcado.hasta > salio ? { ...p, ...marcado.cambio } : p;
          }),
        );
        setPorAclarar((antes) => conLaBusqueda(antes, lista, salio));
        anotar(null);
      } catch (error) {
        if (mia !== pedida.current || signal.aborted) return;
        if (error instanceof ErrorApi && error.estado === 401) return alNoAutorizado(error);
        setPorAclarar(yaSeDice);
        anotar(error);
      } finally {
        enCamino.current--;
      }
    },
    [servicio, q, alNoAutorizado, anotar],
  );

  useEffect(() => {
    pedida.current++; // con otra cosa en el campo, o con la hoja cerrada, lo que venía en camino ya no se pinta
    if (!abierta) return;
    const control = new AbortController();
    const t = setTimeout(() => void buscar(control.signal), ESPERA_BUSQUEDA_MS);
    return () => {
      clearTimeout(t);
      control.abort();
    };
  }, [abierta, buscar, vuelta]);

  /** Lo leído puede ser de hace horas, y con eso se contesta por una alergia: no se enseña mientras llega lo de ahora. */
  const olvidarLoLeido = useCallback(() => {
    setPlatillos(null);
    setAbiertos(new Set());
  }, []);
  // Al cerrar y al abrir la hoja se olvidan los dos avisos: ni se repite nada ni sale después lo que falló con ella cerrada.
  useEffect(() => {
    anotar(null);
    setRechazo(null);
    setPorAclarar(NINGUNO);
    olvidarLoLeido();
  }, [abierta, anotar, olvidarLoLeido]);

  const leyendoComoQuedo = [...porAclarar.values()].some((d) => d.como === 'leyendo');
  useEffect(() => {
    if (!leyendoComoQuedo) return;
    const t = setTimeout(() => setPorAclarar(yaSeDice), ESPERA_ANTES_DE_DECIRLO_MS);
    return () => clearTimeout(t);
  }, [leyendoComoQuedo]);

  // El teléfono vuelve de la bolsa con la hoja abierta. `rechazo` se queda: pudo llegar con la página oculta.
  useEffect(() => {
    if (!abierta) return;
    const alVolver = () => {
      if (document.hidden) return;
      olvidarLoLeido();
      setVuelta((n) => n + 1);
    };
    document.addEventListener('visibilitychange', alVolver);
    return () => document.removeEventListener('visibilitychange', alVolver);
  }, [abierta, olvidarLoLeido]);

  /** La fila de la ficha que se acaba de abrir, hasta traerla a la vista. */
  const porEnsenar = useRef<HTMLElement | null>(null);
  const alternar = (id: string, fila: HTMLElement | null) => {
    const otros = new Set(abiertos);
    const seAbre = !otros.delete(id);
    if (seAbre) otros.add(id);
    porEnsenar.current = seAbre ? fila : null;
    setAbiertos(otros);
  };
  // Cortada por abajo, la ficha parece completa sin decir que se pregunte en la cocina: la fila se trae entera, lo justo.
  useLayoutEffect(() => {
    porEnsenar.current?.scrollIntoView?.({ block: 'nearest' });
    porEnsenar.current = null;
  }, [abiertos]);

  async function cambiar(p: PlatilloOp) {
    const pintar = (cambio: Disponible, hasta: number) => {
      marcados.current.set(p.id, { cambio, hasta });
      setPlatillos((lista) => lista?.map((x) => (x.id === p.id ? { ...x, ...cambio } : x)) ?? null);
    };
    setRechazo(null);
    setPorAclarar((antes) => new Map([...antes].filter(([id]) => id !== p.id)));
    pintar({ ...soloDisponible(p), disponible: !p.disponible }, Infinity);
    const habiaOtra = enviando.current.has(p.id);
    enviando.current.set(p.id, !p.disponible);
    if (habiaOtra) return;
    let consta = soloDisponible(p);
    try {
      let pedido: boolean;
      do {
        pedido = enviando.current.get(p.id)!;
        consta = soloDisponible(await servicio.marcarDisponible(p.id, pedido));
      } while (pedido !== enviando.current.get(p.id));
      pintar(consta, ++reloj.current);
    } catch (error) {
      if (error instanceof ErrorApi && error.estado === 401) return alNoAutorizado(error);
      if (!sinRespuesta(error)) {
        pintar(consta, ++reloj.current);
        return setRechazo(textoDeFallo(error));
      }
      const sinRed = error instanceof ErrorApi && error.estado === ESTADO_SIN_RED;
      const duda = { nombre: p.nombre, disponible: enviando.current.get(p.id)!, sinRed, como: 'leyendo' as const, salio: ++reloj.current };
      marcados.current.delete(p.id);
      setPorAclarar((antes) => new Map(antes).set(p.id, duda));
      // Con la página oculta no sale nada (AC-40.6): al volver se busca otra vez.
      if (!document.hidden) setVuelta((n) => n + 1);
    } finally {
      enviando.current.delete(p.id);
    }
  }
  const sinSaber = (id: string) => ['leyendo', 'sin_leer'].includes(porAclarar.get(id)?.como ?? '');
  const respondido = [rechazo, textoDePorAclarar(porAclarar.values())].filter(Boolean).join(' ');
  const textoDelAviso = respondido || (fallo === null ? null : textoDeFallo(fallo));

  // Una ficha, el aviso u otros resultados corren las filas casi lo que mide una: el toque que iba a un platillo caería en otro.
  // `undefined` sin lista: la primera no movió nada.
  const loQueMueve = platillos ? JSON.stringify([[...abiertos], textoDelAviso, platillos.map((p) => p.id)]) : undefined;
  const recienMovidos = useEnfriamientoTrasCambio(loQueMueve, ESPERA_TRAS_MOVERSE_MS);
  /** Un toque pegado a algo que movió las filas no cuenta, ni en un nombre ni en un interruptor. */
  const siNoVienePegado = (hacer: (boton: HTMLElement) => void) => (ev: MouseEvent<HTMLElement>) => {
    if (!apunta(ev) || !recienMovidos()) hacer(ev.currentTarget);
  };

  return (
    <HojaInferior abierta={abierta} onCerrar={onCerrar} titulo="Agotado" descripcion="Marca lo agotado. Toca un nombre para ver sus alérgenos.">
      <div className={estilos.agotado}>
        <input
          className={estilos.buscar}
          type="search"
          value={q}
          onChange={(ev) => setQ(ev.target.value)}
          placeholder="Buscar platillo"
          aria-label="Buscar platillo"
          maxLength={80}
        />
        {textoDelAviso && (
          <p className={estilos.error} role="alert">
            {textoDelAviso}
          </p>
        )}
        {platillos === null && fallo === null && (
          <p className={estilos.vacio} role="status">
            Cargando los platillos…
          </p>
        )}
        <div className={estilos.lista}>
          {platillos?.length === 0 && <p className={estilos.vacio}>No encontramos ese platillo.</p>}
          {platillos?.map((p) => (
            <div key={p.id} className={estilos.platillo} data-platillo="">
              <div className={estilos.nombrePlatillo}>
                {/* Vacío y encima del texto: su nombre es sólo el del platillo, y lo demás se lee como descripción. */}
                <button
                  type="button"
                  data-cubre=""
                  aria-expanded={abiertos.has(p.id)}
                  aria-label={p.nombre}
                  aria-describedby={`datos-${p.id}`}
                  onClick={siNoVienePegado((boton) => alternar(p.id, boton.closest<HTMLElement>('[data-platillo]')))}
                />
                <div>
                  <span className={estilos.conFlecha}>{p.nombre}</span>
                  <div id={`datos-${p.id}`}>
                    {p.categoria && <small>{p.categoria}</small>}
                    {!sinSaber(p.id) && !p.disponible && p.no_disponible_por && <small>Lo marcó {p.no_disponible_por}</small>}
                  </div>
                </div>
              </div>
              {/* Va antes que el interruptor: con un lector de pantalla es lo que sigue al nombre. Está desde antes de abrirse para que se anuncie. */}
              <div className={estilos.fichaPlatillo} aria-live="polite">
                {abiertos.has(p.id) && <Ficha platillo={p} />}
              </div>
              <button
                type="button"
                // Un interruptor sólo puede decir sí o no: mientras no se sabe, no lo es.
                role={sinSaber(p.id) ? undefined : 'switch'}
                aria-checked={sinSaber(p.id) ? undefined : !p.disponible}
                aria-disabled={sinSaber(p.id) || undefined}
                aria-label={`${p.nombre}: ${sinSaber(p.id) ? 'comprobando' : 'agotado'}`}
                data-sin-saber={sinSaber(p.id) || undefined}
                className={estilos.interruptor}
                onClick={siNoVienePegado(() => {
                  if (!sinSaber(p.id)) void cambiar(p);
                })}
              />
            </div>
          ))}
        </div>
      </div>
    </HojaInferior>
  );
}

/**
 * Lo que el personal contesta sobre un platillo (AC-47.19), con los nombres y el orden que lee el comensal. Sin el dato (un
 * servidor de antes) no se dice nada de alérgenos: «el restaurante no dijo» sería afirmar algo que no se sabe. Con alguno
 * marcado, la lista va en el mismo renglón que lo que falta saber: sola parecería completa (B63).
 */
function Ficha({ platillo: { alergenos, que_lleva } }: { platillo: PlatilloOp }) {
  const queLleva = enUnaFrase(que_lleva);
  return (
    <>
      {alergenos && alergenos.length === 0 && <p>El restaurante no dijo qué alérgenos lleva.</p>}
      {alergenos && alergenos.length > 0 && (
        <p>
          <strong>Contiene:</strong> {alergenos.map(nombreDeClave).join(', ')}. De los demás alérgenos el restaurante no dijo nada.
        </p>
      )}
      {queLleva && (
        <p>
          <strong>Algo de lo que lleva:</strong> {queLleva}. No es todo.
        </p>
      )}
      <p>Si es por una alergia, pregunta en la cocina antes de contestar.</p>
    </>
  );
}
