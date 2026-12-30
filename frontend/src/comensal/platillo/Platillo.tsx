import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { Boton, Chip, Ilustracion } from '../../compartido/componentes';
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
import ordenEstilos from '../orden/Orden.module.css';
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
  /** Abre la hoja «Mi orden» sin salir del detalle. */
  onVerOrden?: () => void;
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
export function PlatilloVista({ id, servicio, enMemoria = null, alLeerElMenu, alPintar, analitica, onAgregar, onVerOrden, avisoOrden, cuentaCerrada, porPreguntar, onVolver }: PropsPlatilloVista) {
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
  return <DetalleListo platillo={estado.platillo} porPreguntar={frases} aviso={estado.aviso} onReintentar={reintentar} onAgregar={onAgregar} onVerOrden={onVerOrden} avisoOrden={avisoOrden} cuentaCerrada={cuentaCerrada} onVolver={onVolver} />;
}

/** La capa sobre el menú: pantalla completa, con su propio desplazamiento (el del menú no se toca). */
export function CapaPlatillo({ children }: { children: ReactNode }) {
  return <div className={estilos.capa}>{children}</div>;
}

function BotonVolver({ onVolver }: { onVolver: () => void }) {
  return (
    <Boton variante="secundario" compacto onClick={onVolver} aria-label="Volver al menú" data-salida>
      <span aria-hidden="true">← </span>Menú
    </Boton>
  );
}

export function EsqueletoPlatillo({ onVolver }: { onVolver: () => void }) {
  return (
    <Pantalla className={estilos.detalle}>
      <div className={estilos.barra}>
        <BotonVolver onVolver={onVolver} />
      </div>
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

function DetalleListo({ platillo, porPreguntar = [], aviso, onReintentar, onAgregar, onVerOrden, avisoOrden, cuentaCerrada = false, onVolver }: { platillo: PlatilloVisto; porPreguntar?: string[]; aviso: AvisoDetalle | null; onReintentar: () => void; onAgregar?: PropsPlatilloVista['onAgregar']; onVerOrden?: () => void; avisoOrden?: string | null; cuentaCerrada?: boolean; onVolver: () => void }) {
  const titulo = useFocoEnTitulo();
  const agotado = !platillo.disponible;
  const alergenos = platillo.alergenos.map(nombreDeClave);
  const queLleva = enUnaFrase(platillo.que_lleva);
  return (
    <Pantalla className={estilos.detalle}>
      <div className={estilos.barra}>
        <BotonVolver onVolver={onVolver} />
      </div>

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
      {/* Con la cuenta cerrada tampoco hay «Ver mi orden»: esa hoja ofrece pedir. */}
      {/* Lo que hay que preguntar va en el pie, no en el texto: se lee al decidir y sin bajar (AC-47.3). */}
      <Pie platillo={platillo} porPreguntar={porPreguntar} onAgregar={onAgregar} onVerOrden={onVerOrden} avisoOrden={avisoOrden} cuentaCerrada={cuentaCerrada} />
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

type PropsPie = Pick<PropsPlatilloVista, 'onAgregar' | 'onVerOrden'>;

/**
 * El pie es uno solo, se pueda pedir o no: la zona que anuncia lo que hay que preguntar tiene que estar desde antes de que
 * cambie, también en un agotado y al agotarse. Sin nada que decir ni que tocar no se ve.
 */
function Pie({ platillo, porPreguntar, onAgregar, onVerOrden, avisoOrden = null, cuentaCerrada }: PropsPie & { platillo: PlatilloVisto; porPreguntar: string[]; avisoOrden?: string | null; cuentaCerrada: boolean }) {
  const [fallo, setFallo] = useState(false);
  const agotado = !platillo.disponible;
  const cerrada = cuentaCerrada && !agotado;
  const sePide = !agotado && !cuentaCerrada;
  // Lo que falló antes no vuelve a salir cuando vuelve a haber.
  if (fallo && !sePide) setFallo(false);
  return (
    <div className={`${ordenEstilos.pie} ${estilos.pie}`} data-vacio={agotado && porPreguntar.length === 0 ? 'si' : 'no'}>
      <AvisosDelPie rol={cerrada ? 'status' : 'alert'} mensaje={cerrada ? 'Tu cuenta está cerrada: ya no puedes agregar platillos.' : fallo ? avisoOrden : null} frases={porPreguntar} />
      {sePide && <Agregar platilloId={platillo.id} precio={Number(platillo.precio)} onAgregar={onAgregar} onVerOrden={onVerOrden} onFallo={setFallo} />}
    </div>
  );
}

function Agregar({ platilloId, precio, onAgregar, onVerOrden, onFallo }: PropsPie & { platilloId: string; precio: number; onFallo: (fallo: boolean) => void }) {
  const [cantidad, setCantidad] = useState(1);
  const [agregado, setAgregado] = useState(false);
  // Cada éxito vuelve a montar el aviso: el anterior ya salió (animación `forwards` con `visibility: hidden`).
  const [avisos, setAvisos] = useState(0);
  const [enCurso, setEnCurso] = useState(false);
  const cambiar = (n: number) => {
    setAgregado(false);
    setCantidad(n);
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
    if (ok) setCantidad(1);
  };
  const total = Number.isFinite(precio) ? cantidad * precio : null;
  return (
    <div className={estilos.botones}>
      {onAgregar && (
        <div className={ordenEstilos.paso} role="group" aria-label="Cantidad">
          <button type="button" className={ordenEstilos.pasoBoton} aria-label="Quitar uno" disabled={cantidad <= 1} onClick={() => cambiar(cantidad - 1)}>
            −
          </button>
          <span className={ordenEstilos.cantidad}>{cantidad}</span>
          <button type="button" className={ordenEstilos.pasoBoton} aria-label="Agregar uno" disabled={cantidad >= 99} onClick={() => cambiar(cantidad + 1)}>
            +
          </button>
        </div>
      )}
      <Boton ancho disabled={!onAgregar || enCurso} className={ordenEstilos.pieAgregar} onClick={() => void agregar()}>
        {onAgregar ? `Agregar a mi orden${total !== null ? ` · ${formatearPrecio(total)}` : ''}` : 'Agregar a mi orden · Pronto'}
      </Boton>
      {agregado && (
        <p key={avisos} className={ordenEstilos.agregado} role="status">
          Agregado a tu orden
        </p>
      )}
      {onVerOrden && (
        <Boton variante="secundario" compacto onClick={onVerOrden}>
          Ver mi orden
        </Boton>
      )}
    </div>
  );
}
