import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { Boton, Chip, Ilustracion, Rebota } from '../../compartido/componentes';
import { Pantalla, estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import { analiticaDelComensal, type Analitica } from '../analitica/cola';
import { PantallaError } from '../entrada/PantallaError';
import { useFocoEnTitulo } from '../entrada/useFocoEnTitulo';
import { AVISO_ALERGENOS } from '../menu/avisos';
import { nombreDeClave } from '../menu/filtros';
import { urlDeFotoSegura } from '../menu/ImagenPlatillo';
import { PorPreguntar } from '../menu/PorPreguntar';
import { formatearPrecio } from '../menu/precio';
import type { PlatilloLeido } from '../menu/usePorPreguntar';
import estilos from './Platillo.module.css';
import { enUnaFrase } from './queLleva';
import type { ServicioPlatillo } from './servicioPlatillo';
import { usePlatillo, type AvisoDetalle, type OpcionesPlatillo } from './usePlatillo';

type PlatilloVisto = NonNullable<OpcionesPlatillo['enMemoria']>;

export interface PropsPlatilloVista extends Pick<OpcionesPlatillo, 'alLeerElMenu'> {
  /** El `:id` de la ruta. */
  id: string;
  servicio: ServicioPlatillo;
  /** Lo que el menú ya trae de este platillo (si se abrió desde ahí): se pinta al instante. */
  enMemoria?: PlatilloVisto | null;
  /** Avisa cuando ya se ve el platillo (no el esqueleto ni un fallo). */
  alPintar?: () => void;
  analitica?: Analitica;
  /** Agrega a mi orden (T-3.5): `true` si el servidor la aceptó. Sin ella el botón se ve y no hace nada. */
  onAgregar?: (platilloId: string, cantidad: number) => Promise<boolean>;
  /** La que ya se había elegido aquí antes de ir a «Mi mesa» y volver, y a quién decirle la de ahora: esta pantalla se desmonta. */
  cantidad?: number;
  alElegirCantidad?: (cantidad: number) => void;
  /** Abre la hoja «Mi orden» sin salir del detalle. */
  onVerOrden?: () => void;
  /** Cuántos platillos lleva mi orden (piezas, no renglones): el número del botón que la abre. */
  piezas?: number;
  /** El aviso de la orden (texto) para mostrar en el pie cuando agregar falla: la hoja de la orden suele estar cerrada. */
  avisoOrden?: string | null;
  /** Mi cuenta está cerrada: en el pie no hay con qué pedir, se dice por qué (AC-29.6). */
  cuentaCerrada?: boolean;
  /** Por qué palabras hay que preguntar con los filtros puestos (AC-47.3): se lee sobre lo que se dice aquí del platillo. */
  porPreguntar?: (platillo: PlatilloLeido) => string[];
  /** «Volver al menú»: el botón de la pantalla. */
  onVolver: () => void;
}

/**
 * `/m/:codigo/platillo/:id`: el detalle de un platillo. Cada apertura es una instancia (la ruta la monta
 * con la `key` de la navegación): un `dish_view` por instancia, sólo cuando se sabe que el platillo
 * existe, y nunca por render ni por el doble efecto de StrictMode.
 */
export function PlatilloVista({ id, servicio, enMemoria = null, alLeerElMenu, alPintar, analitica, onAgregar, cantidad, alElegirCantidad, onVerOrden, piezas, avisoOrden, cuentaCerrada, porPreguntar, onVolver }: PropsPlatilloVista) {
  const { estado, reintentar } = usePlatillo({ id, servicio, enMemoria, alLeerElMenu });
  const cola = useMemo(() => analitica ?? analiticaDelComensal(), [analitica]);
  const registrado = useRef(false);
  const existe = estado.fase === 'listo' && estado.confirmado;
  useEffect(() => {
    if (!existe || registrado.current) return;
    registrado.current = true;
    cola.registrar('dish_view', id);
  }, [existe, cola, id]);

  const seVe = estado.fase === 'listo';
  useEffect(() => {
    if (seVe) alPintar?.();
  }, [seVe, alPintar]);

  if (estado.fase === 'cargando') return <EsqueletoPlatillo onVolver={onVolver} />;
  if (estado.fase === 'no_existe') return <PlatilloNoExiste onVolver={onVolver} />;
  if (estado.fase === 'error') {
    return (
      <PantallaError clase={estado.clase} reintentarEn={estado.reintentarEn} onReintentar={reintentar}>
        <Boton variante="secundario" onClick={onVolver}>
          Volver al menú
        </Boton>
      </PantallaError>
    );
  }
  const frases = porPreguntar && [...new Set(estado.dicho.flatMap((d) => porPreguntar(d)))];
  return <DetalleListo platillo={estado.platillo} porPreguntar={frases} aviso={estado.aviso} onReintentar={reintentar} onAgregar={onAgregar} cantidad={cantidad} alElegirCantidad={alElegirCantidad} onVerOrden={onVerOrden} piezas={piezas} avisoOrden={avisoOrden} cuentaCerrada={cuentaCerrada} onVolver={onVolver} />;
}

/** La capa sobre el menú: pantalla completa, con su propio desplazamiento (el del menú no se toca). */
export function CapaPlatillo({ children }: { children: ReactNode }) {
  return <div className={estilos.capa}>{children}</div>;
}

/* La fila de arriba (T-4.150): la flecha a la izquierda y «Mi orden» a la derecha, fijas sobre la foto. Van fuera de
   `.contenido`, cuya animación las ataría a su caja. Las dos son `data-salida`: los avisos de la mesa se ponen debajo
   de la salida de la pantalla de encima (van a la misma altura), y «Mi orden» va al final del documento por el orden del foco. */
function BotonVolver({ onVolver }: { onVolver: () => void }) {
  return (
    <button type="button" className={`${estilos.redondo} ${estilos.volver}`} onClick={onVolver} aria-label="Volver al menú" data-salida="">
      <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false">
        <path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

function BotonMiOrden({ piezas, onClick }: { piezas: number; onClick: () => void }) {
  const nombre = piezas > 0 ? `Ver mi orden, ${piezas} ${piezas === 1 ? 'platillo' : 'platillos'}` : 'Ver mi orden';
  return (
    <button type="button" className={`${estilos.redondo} ${estilos.miOrden}`} onClick={onClick} aria-label={nombre} data-salida="">
      <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false">
        <path d="M6 8h12l-1 12H7L6 8z M9 8V6.5a3 3 0 0 1 6 0V8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className={estilos.globo} data-vacio={piezas > 0 ? 'no' : 'si'} aria-hidden="true">
        <Rebota valor={piezas}>{piezas > 0 ? piezas : null}</Rebota>
      </span>
    </button>
  );
}

export function EsqueletoPlatillo({ onVolver }: { onVolver: () => void }) {
  return (
    <Pantalla className={estilos.detalle}>
      <BotonVolver onVolver={onVolver} />
      <div className={estilos.esqueleto} role="status" aria-live="polite">
        <span className={estilos.soloLectores}>Preparando el platillo…</span>
        <div className={estilos.contenido} aria-hidden="true">
          {/* El mismo marco 4:3 que la foto real: nada se mueve cuando llega. */}
          <div className={`${estilos.foto} ${estilos.bloque}`} />
          <div className={estilos.texto}>
            <div className={`${estilos.bloque} ${estilos.bloqueTitulo}`} />
            <div className={`${estilos.bloque} ${estilos.bloqueLinea}`} />
            <div className={`${estilos.bloque} ${estilos.bloqueLinea}`} />
          </div>
        </div>
      </div>
    </Pantalla>
  );
}

export function PlatilloNoExiste({ onVolver }: { onVolver: () => void }) {
  const titulo = useFocoEnTitulo();
  return (
    <Pantalla>
      <div className={e.centrado} role="alert">
        <div className={e.ilustracion} aria-hidden="true">
          –
        </div>
        <h1 ref={titulo} tabIndex={-1} className={`${e.titulo} ${estilos.titulo}`}>
          Este platillo ya no está en el menú
        </h1>
        <p className={e.texto}>Puede que el restaurante lo haya quitado. Vuelve al menú para ver lo que hay hoy.</p>
        {/* Sin «Reintentar»: pedirlo otra vez no lo trae de vuelta. */}
        <Boton onClick={onVolver}>Volver al menú</Boton>
        {/* Aquí la salida está al centro: se marca el sitio de la fila de arriba, para que los avisos de la mesa queden
            donde en el platillo. Marcar el botón los mandaba fuera de la pantalla con la ventana baja o la letra grande. */}
        <span className={estilos.lugarDeLaFila} data-salida="" aria-hidden="true" />
      </div>
    </Pantalla>
  );
}

/** La foto grande (4:3, con el tamaño reservado) o, sin ella o si no carga, la ilustración de la categoría. */
const FotoDetalle = memo(function FotoDetalle({ platillo }: { platillo: PlatilloVisto }) {
  const foto = platillo.imagen_tipo === 'foto' ? urlDeFotoSegura(platillo.foto_detalle_url) : null;
  // Se recuerda cuál foto falló: otra URL merece otro intento.
  const [rota, setRota] = useState<string | null>(null);
  const conFoto = foto !== null && rota !== foto;
  return (
    <div className={estilos.foto} data-con-foto={conFoto ? 'si' : 'no'} data-agotado={platillo.disponible ? 'no' : 'si'}>
      {conFoto ? (
        <img src={foto} alt={`Foto de ${platillo.nombre}`} width={800} height={600} decoding="async" className={estilos.imagen} referrerPolicy="no-referrer" onError={() => setRota(foto)} />
      ) : (
        <span className={estilos.ilustracion}>
          <Ilustracion clave={platillo.ilustracion_clave} />
        </span>
      )}
    </div>
  );
});

function Picante({ nivel }: { nivel: number }) {
  const total = Math.min(Math.max(Math.round(nivel), 0), 5);
  return (
    <span className={estilos.picante}>
      <span className={estilos.puntos} aria-hidden="true">
        {[1, 2, 3, 4, 5].map((n) => (
          <span key={n} className={`${estilos.punto} ${n <= total ? estilos.puntoActivo : ''}`} />
        ))}
      </span>
      <span>Picante {total} de 5</span>
    </span>
  );
}

function AvisoReintento({ aviso, onReintentar }: { aviso: AvisoDetalle; onReintentar: () => void }) {
  const [falta, setFalta] = useState(aviso.clase === 'limite' ? Math.min(Math.ceil(aviso.reintentarEn ?? 5), 60) : 0);
  useEffect(() => {
    if (falta <= 0) return;
    const t = setTimeout(() => setFalta((f) => f - 1), 1000);
    return () => clearTimeout(t);
  }, [falta]);
  const texto =
    aviso.clase === 'sin_conexion'
      ? 'Sin conexión. Te mostramos lo que ya teníamos y lo intentamos de nuevo en cuanto vuelva.'
      : aviso.clase === 'limite'
        ? 'Vamos un poco rápido. Espera unos segundos para actualizar el platillo.'
        : 'No pudimos actualizar el platillo. Te mostramos lo que ya teníamos.';
  return (
    <div className={estilos.avisoRed} role="status">
      <p>{texto}</p>
      <Boton variante="secundario" compacto disabled={falta > 0} onClick={onReintentar}>
        {falta > 0 ? `Reintentar (${falta} s)` : 'Reintentar'}
      </Boton>
    </div>
  );
}

function DetalleListo({ platillo, porPreguntar = [], aviso, onReintentar, onAgregar, cantidad, alElegirCantidad, onVerOrden, piezas = 0, avisoOrden, cuentaCerrada = false, onVolver }: PropsPie & { platillo: PlatilloVisto; porPreguntar?: string[]; aviso: AvisoDetalle | null; onReintentar: () => void; onVerOrden?: () => void; piezas?: number; avisoOrden?: string | null; cuentaCerrada?: boolean; onVolver: () => void }) {
  const titulo = useFocoEnTitulo();
  const agotado = !platillo.disponible;
  const alergenos = platillo.alergenos.map(nombreDeClave);
  const queLleva = enUnaFrase(platillo.que_lleva);
  return (
    <Pantalla className={estilos.detalle}>
      <BotonVolver onVolver={onVolver} />

      {aviso && <AvisoReintento aviso={aviso} onReintentar={onReintentar} />}

      <article className={estilos.contenido} aria-labelledby="titulo-platillo">
        <FotoDetalle platillo={platillo} />
        <div className={estilos.texto}>
          {platillo.categoria_nombre && <p className={e.sobretitulo}>{platillo.categoria_nombre}</p>}
          {/* Recibe el foco al abrir: con él se lee también por qué hay que preguntar. */}
          <h1 id="titulo-platillo" ref={titulo} tabIndex={-1} aria-describedby={porPreguntar.length > 0 ? 'por-preguntar' : undefined} className={estilos.nombre} data-agotado={agotado ? 'si' : 'no'}>
            {platillo.nombre}
          </h1>
          <div className={estilos.precioFila}>
            <span className={estilos.precio} data-agotado={agotado ? 'si' : 'no'}>
              {formatearPrecio(platillo.precio)}
            </span>
            {agotado && <Chip>Agotado hoy</Chip>}
            {platillo.etiquetas.map((t) => (
              <Chip key={t} tono="exito">
                {nombreDeClave(t)}
              </Chip>
            ))}
          </div>

          {platillo.descripcion && <p className={estilos.descripcion}>{platillo.descripcion}</p>}

          {(platillo.nivel_picante > 0 || platillo.calorias != null) && (
            <ul className={estilos.datos}>
              {platillo.nivel_picante > 0 && (
                <li>
                  <Picante nivel={platillo.nivel_picante} />
                </li>
              )}
              {platillo.calorias != null && <li>{platillo.calorias} kcal</li>}
            </ul>
          )}

          {/* «No es todo.» va en el mismo renglón: sin él parecería la lista completa (AC-47.13). */}
          {queLleva && (
            <p className={estilos.queLleva}>
              <strong>Algo de lo que lleva:</strong> {queLleva}. No es todo.
            </p>
          )}

          <section className={estilos.alergenos} aria-label="Alérgenos">
            {alergenos.length > 0 ? (
              <p className={estilos.contiene}>
                {`Contiene: ${alergenos.join(', ')}`}
                <span>. De los demás alérgenos el restaurante no dijo nada: pregunta.</span>
              </p>
            ) : (
              <p className={estilos.contiene}>El restaurante no declaró alérgenos en este platillo.</p>
            )}
            {/* AC-05.3: siempre a la vista, sin forma de cerrarlo. */}
            <p className={estilos.aviso}>{AVISO_ALERGENOS}</p>
          </section>

          {agotado && <p className={estilos.agotadoAviso}>Hoy no se puede pedir este platillo.</p>}
        </div>
      </article>

      {/* Fijo abajo en todas las pantallas (decisión de Calvin del 12 de noviembre): nunca queda bajo el pliegue. */}
      {/* Lo que hay que preguntar va en el pie, no en el texto: se lee al decidir y sin bajar (AC-47.3). */}
      <Pie platillo={platillo} porPreguntar={porPreguntar} onAgregar={onAgregar} cantidad={cantidad} alElegirCantidad={alElegirCantidad} avisoOrden={avisoOrden} cuentaCerrada={cuentaCerrada} />

      {/* Al final, como antes: el foco va de la flecha al título y de ahí a lo demás. Con la cuenta cerrada no sale: esa
          hoja ofrece pedir. */}
      {onVerOrden && !cuentaCerrada && <BotonMiOrden piezas={piezas} onClick={onVerOrden} />}
    </Pantalla>
  );
}

/**
 * Los avisos del pie, en una sola caja con tope de alto: por qué no se pudo agregar (o que la cuenta está cerrada) y por qué
 * hay que preguntar. Lo que no cabe se recorre dentro, también con el teclado; lo que acaba de pasar va arriba y a la vista.
 */
function AvisosDelPie({ mensaje = null, rol = 'alert', frases }: { mensaje?: string | null; rol?: 'alert' | 'status'; frases: string[] }) {
  const caja = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (mensaje && caja.current) caja.current.scrollTop = 0;
  }, [mensaje]);
  const vacia = !mensaje && frases.length === 0;
  return (
    <div ref={caja} className={estilos.avisos} data-vacia={vacia ? 'si' : 'no'} {...(!vacia && { role: 'group', 'aria-label': 'Avisos de este platillo', tabIndex: 0 })}>
      {mensaje && (
        <p key={rol} className={estilos.mensaje} role={rol}>
          {mensaje}
        </p>
      )}
      <PorPreguntar id="por-preguntar" frases={frases} enElPie />
    </div>
  );
}

type PropsPie = Pick<PropsPlatilloVista, 'onAgregar' | 'cantidad' | 'alElegirCantidad'>;

/**
 * El pie es uno solo, se pueda pedir o no: la zona que anuncia lo que hay que preguntar tiene que estar desde antes de que
 * cambie, también en un agotado y al agotarse. Sin nada que decir ni que tocar no se ve.
 */
function Pie({ platillo, porPreguntar, avisoOrden = null, cuentaCerrada, ...deAgregar }: PropsPie & { platillo: PlatilloVisto; porPreguntar: string[]; avisoOrden?: string | null; cuentaCerrada: boolean }) {
  const [fallo, setFallo] = useState(false);
  const agotado = !platillo.disponible;
  const cerrada = cuentaCerrada && !agotado;
  const sePide = !agotado && !cuentaCerrada;
  // Lo que falló antes no vuelve a salir cuando vuelve a haber.
  if (fallo && !sePide) setFallo(false);
  return (
    <div className={estilos.pie} data-vacio={agotado && porPreguntar.length === 0 ? 'si' : 'no'}>
      <AvisosDelPie rol={cerrada ? 'status' : 'alert'} mensaje={cerrada ? 'Tu cuenta está cerrada: ya no puedes agregar platillos.' : fallo ? avisoOrden : null} frases={porPreguntar} />
      {sePide && <Agregar platilloId={platillo.id} precio={Number(platillo.precio)} {...deAgregar} onFallo={setFallo} />}
    </div>
  );
}

function Agregar({ platilloId, precio, onAgregar, cantidad: elegida = 1, alElegirCantidad, onFallo }: PropsPie & { platilloId: string; precio: number; onFallo: (fallo: boolean) => void }) {
  const [cantidad, setCantidad] = useState(elegida);
  const elegir = (n: number) => {
    setCantidad(n);
    alElegirCantidad?.(n);
  };
  const [agregado, setAgregado] = useState(false);
  // Cada éxito vuelve a montar el aviso: el anterior ya salió (animación `forwards` con `visibility: hidden`).
  const [avisos, setAvisos] = useState(0);
  const [enCurso, setEnCurso] = useState(false);
  const cambiar = (n: number) => {
    setAgregado(false);
    elegir(n);
  };
  const agregar = async () => {
    if (!onAgregar || enCurso) return;
    setEnCurso(true);
    onFallo(false);
    const ok = await onAgregar(platilloId, cantidad);
    setEnCurso(false);
    setAgregado(ok);
    if (ok) setAvisos((n) => n + 1);
    onFallo(!ok);
    if (ok) elegir(1);
  };
  const total = Number.isFinite(precio) ? cantidad * precio : null;
  return (
    <div className={estilos.botones}>
      {onAgregar && (
        <div className={estilos.paso} role="group" aria-label="Cantidad">
          <button type="button" className={estilos.pasoBoton} aria-label="Quitar uno" disabled={cantidad <= 1} onClick={() => cambiar(cantidad - 1)}>
            −
          </button>
          <span className={estilos.cantidad}>{cantidad}</span>
          <button type="button" className={estilos.pasoBoton} aria-label="Agregar uno" disabled={cantidad >= 99} onClick={() => cambiar(cantidad + 1)}>
            +
          </button>
        </div>
      )}
      <Boton disabled={!onAgregar || enCurso} className={estilos.agregar} onClick={() => void agregar()}>
        {onAgregar ? `Agregar${total !== null ? ` · ${formatearPrecio(total)}` : ''}` : 'Agregar · Pronto'}
      </Boton>
      {agregado && (
        // Flota sobre el pie: no le quita lugar al renglón ni lo parte.
        <p key={avisos} className={estilos.agregado} role="status">
          Agregado a tu orden
        </p>
      )}
    </div>
  );
}
