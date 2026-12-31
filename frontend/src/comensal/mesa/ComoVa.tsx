/**
 * En qué va lo que ya salió (T-4.152): el aviso de que el mesero ya tiene la orden, los tres pasos y «Comida entregada».
 * Las piezas se reparten en «Mi mesa» (`MiMesa.tsx`) antes y después de la gente; qué se enseña lo decide `modeloDeComoVa.ts`.
 * No promete lo que no sabe: ni minutos, ni porcentaje, ni quién viene (AC-50.17).
 */
import { useEffect, useLayoutEffect, useRef, type MouseEvent, type RefObject } from 'react';

import { Boton, Rebota } from '../../compartido/componentes';
import type { Partida } from '../cuenta/servicioCuenta';
import type { DelMenu } from '../menu/delMenu';
import { Renglon } from '../orden/Renglon';
import { pesos } from '../orden/textos';
import estilos from './ComoVa.module.css';
import { perdioElFoco } from './foco';
import type { Comanda, EstadoDeComanda, ModeloDeComoVa } from './modeloDeComoVa';
import { PieDePagina, useIrArriba, useSeMueveSola } from './Pagina';

const PASOS = ['Enviada', 'En la cocina', 'Servida'] as const;
const NUMERO_DE_PASO: Record<EstadoDeComanda, number> = { abierta: 0, atendida: 1, servida: 2, cancelada: 0 };
/** Las mismas palabras que la barra del menú (`orden/BarraOrden.tsx`). */
const NOMBRE_DEL_ESTADO: Record<EstadoDeComanda, string> = { abierta: 'Enviada', atendida: 'En la cocina', servida: 'Servida', cancelada: 'Cancelada' };

const TRAZOS = {
  bien: 'M5 12.500l4.500 4.500L19 7.500',
  olla: 'M4 11h16v5a4 4 0 01-4 4H8a4 4 0 01-4-4zM2 11h20M9 7c-1-1.500 1-2 0-4M15 7c-1-1.500 1-2 0-4',
  servicio: 'M3 18h18M5 15a7 7 0 0114 0M12 8V5M10 5h4',
  campana: 'M6 16V11a6 6 0 0112 0v5l2 2H4zM10 21h4',
  mas: 'M12 5v14M5 12h14',
  cuenta: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
  abajo: 'M6 9l6 6 6-6',
} as const;

function Icono({ de, tamano = 20, className }: { de: keyof typeof TRAZOS; tamano?: number; className?: string }) {
  return (
    <svg className={className} width={tamano} height={tamano} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={TRAZOS[de]} />
    </svg>
  );
}

/** Con qué se dice que ya no hay botones con el foco: pasa a lo que se anuncia, que dice qué pasó. */
function useElFocoSigue(refEstado: RefObject<HTMLDivElement | null>, modelo: ModeloDeComoVa) {
  const { vista, cerrada, principal, entregada } = modelo;
  const clave = `${vista}:${principal?.estado ?? ''}:${entregada}:${cerrada}`;
  const previa = useRef(clave);
  useEffect(() => {
    if (previa.current === clave) return;
    previa.current = clave;
    if ((vista === 'avisando' || vista === 'va' || cerrada) && perdioElFoco()) refEstado.current?.focus({ preventScroll: true });
  }, [clave, vista, cerrada, refEstado]);
}

/** Lo que cambia solo mueve la página bajo un dedo (AC-50.26), y al enseñar «cómo va» o «entregada», desde arriba. */
function useSeMueveLaPagina(modelo: ModeloDeComoVa, hayMesa: boolean) {
  const { vista, cerrada, principal, entregada, todoCancelado, mias, otras } = modelo;
  const alaVista = vista === 'avisando' || vista === 'va' ? `${vista}:${principal?.id}` : '';
  useSeMueveSola(
    hayMesa
      ? JSON.stringify([
          alaVista,
          principal && [principal.id, principal.estado],
          otras.map((c) => [c.id, c.estado]),
          mias?.map((p) => [p.item_id, p.estado]) ?? [],
          entregada,
          todoCancelado,
        ])
      : undefined,
  );
  useSeMueveSola(cerrada);

  const irArriba = useIrArriba();
  const enVa = vista === 'va';
  const antes = useRef({ enVa, entregada });
  useLayoutEffect(() => {
    if ((enVa && !antes.current.enVa) || (entregada && !antes.current.entregada && enVa)) irArriba();
    antes.current = { enVa, entregada };
  }, [enVa, entregada, irArriba]);
}

export interface PropsComoVaArriba {
  modelo: ModeloDeComoVa;
  hayMesa: boolean;
}

/**
 * Los pasos y lo que se anuncia. La región existe desde que la página abre, vacía si no hay nada que decir: así lo que llega
 * se oye (una sola vez) y no toda la lista. Se monta siempre; por eso lleva lo que mira los cambios.
 *
 * Ni ésta ni la de las otras órdenes llevan nombre: en un iPhone, una zona que se anuncia y tiene `aria-label` queda como un
 * solo elemento, y con VoiceOver no se llega a lo de dentro.
 */
export function ComoVaArriba({ modelo, hayMesa }: PropsComoVaArriba) {
  const { vista, cerrada, principal } = modelo;
  const refEstado = useRef<HTMLDivElement>(null);
  useSeMueveLaPagina(modelo, hayMesa);
  useElFocoSigue(refEstado, modelo);
  const enVa = vista === 'va' && principal !== null;
  return (
    <>
      {enVa && !modelo.todoCancelado && principal.estado !== 'cancelada' && <Pasos estado={principal.estado} />}
      <div ref={refEstado} role="status" data-como-va="estado" tabIndex={-1} className={estilos.anuncio}>
        {cerrada && <p className={estilos.cerrada}>Tu cuenta está cerrada.</p>}
        {vista === 'avisando' && (
          <div className={estilos.banda}>
            <span className={estilos.moneda}>
              <Icono de="servicio" tamano={22} />
            </span>
            <p>
              <strong>Tu mesero ya tiene la orden</strong>
              <span className={estilos.chico}>Cuando la tome, pasa a la cocina.</span>
            </p>
          </div>
        )}
        {enVa && <EstadoEnGrande modelo={modelo} principal={principal} />}
      </div>
    </>
  );
}

function Pasos({ estado }: { estado: EstadoDeComanda }) {
  const n = NUMERO_DE_PASO[estado];
  const dibujos = ['bien', 'olla', 'servicio'] as const;
  return (
    <ol className={estilos.pasos} aria-label="Cómo va la orden">
      {PASOS.map((nombre, k) => (
        <li key={nombre} className={k < n ? estilos.hecho : k === n ? estilos.ahora : undefined} aria-current={k === n ? 'step' : undefined}>
          <span className={estilos.bola}>
            <Icono de={k < n ? 'bien' : dibujos[k]!} tamano={22} />
          </span>
          <span>{nombre}</span>
        </li>
      ))}
    </ol>
  );
}

interface Texto {
  dibujo: keyof typeof TRAZOS;
  titulo: string;
  cursiva?: string;
  debajo?: string;
}

/** Qué se dice en grande, según en qué va; nunca más de lo que se sabe. */
function textoDeLaOrden({ entregada, todoCancelado, porServir, pedi, cerrada }: ModeloDeComoVa, principal: Comanda): Texto {
  if (entregada) return { dibujo: 'bien', titulo: 'Comida entregada', cursiva: '¡Disfruta tu comida!', debajo: cerrada ? undefined : 'Cuando termines, cierra tu cuenta aquí.' };
  if (todoCancelado) return { dibujo: 'servicio', titulo: 'Lo que pediste se canceló', debajo: 'No se cobra.' };
  if (principal.estado === 'abierta') return { dibujo: 'servicio', titulo: 'Tu mesero ya tiene la orden', debajo: 'Cuando la tome, pasa a la cocina.' };
  const mia = pedi(principal);
  if (principal.estado === 'atendida') return { dibujo: 'olla', titulo: mia ? 'Tu comida se está preparando' : 'La orden de la mesa se está preparando', debajo: 'Aquí vas a ver cuando la sirvan.' };
  if (principal.estado === 'cancelada') return { dibujo: 'servicio', titulo: mia ? 'Lo que pediste se canceló' : 'La orden de la mesa se canceló', debajo: 'No se cobra.' };
  const faltan = porServir.filter((c) => c.id !== principal.id).map((c) => c.secuencia);
  if (mia && faltan.length > 0) {
    const cuales = faltan.length === 1 ? `Falta la orden ${faltan[0]}.` : `Faltan las órdenes ${faltan.slice(0, -1).join(', ')} y ${faltan.at(-1)}.`;
    return { dibujo: 'bien', titulo: `La orden ${principal.secuencia} ya se sirvió`, debajo: cuales };
  }
  return { dibujo: 'bien', titulo: 'La orden ya se sirvió' };
}

function EstadoEnGrande({ modelo, principal }: { modelo: ModeloDeComoVa; principal: Comanda }) {
  const texto = textoDeLaOrden(modelo, principal);
  const enLaCocina = !modelo.entregada && !modelo.todoCancelado && principal.estado === 'atendida';
  return (
    <div className={estilos.estado}>
      <Rebota como="span" valor={texto.titulo} className={`${estilos.grande} ${modelo.entregada ? estilos.lleno : ''}`}>
        <Icono de={texto.dibujo} tamano={52} />
      </Rebota>
      <h2 className={estilos.titulo}>{texto.titulo}</h2>
      {texto.cursiva && <p className={estilos.cursiva}>{texto.cursiva}</p>}
      {texto.debajo && <p className={estilos.suave}>{texto.debajo}</p>}
      {/* Brillo indeterminado: dice que se está haciendo, no cuánto falta. */}
      {enLaCocina && (
        <span className={estilos.preparando} data-brillo="" aria-hidden="true" />
      )}
    </div>
  );
}

export interface PropsLoPedido {
  modelo: ModeloDeComoVa;
  delMenu: DelMenu;
  onAbrirPlatillo?: (platilloId: string) => void;
}

/** «Lo que pediste» en la orden que va en grande, y las demás en un renglón cada una (AC-50.16, AC-50.18). */
export function ComoVaMedio({ modelo, delMenu, onAbrirPlatillo }: PropsLoPedido) {
  if (modelo.vista !== 'va' || !modelo.principal) return null;
  return (
    <>
      <LoQuePedi modelo={modelo} titulo="Lo que pediste" delMenu={delMenu} onAbrirPlatillo={onAbrirPlatillo} />
      <Otras modelo={modelo} />
    </>
  );
}

function LoQuePedi({ modelo, titulo, delMenu, onAbrirPlatillo }: PropsLoPedido & { titulo: string }) {
  const { principal, mias } = modelo;
  const partidas = mias?.filter((p) => p.ronda === principal!.secuencia) ?? [];
  if (partidas.length === 0) return null;
  const total = suma(partidas);
  return (
    <section aria-label={titulo} className={estilos.pedido}>
      <div className={estilos.filaTitulo}>
        <h2 className={estilos.subtitulo}>{titulo}</h2>
        {total > 0 && (
          <span className={estilos.precio} data-total="">
            {pesos(total / 100)}
          </span>
        )}
      </div>
      <ul className={estilos.lista} aria-label={`Lo que pediste en la orden ${principal!.secuencia}`}>
        {partidas.map((p) => {
          const vigente = p.estado === 'vigente';
          return (
            <Renglon
              key={p.item_id}
              nombre={p.nombre}
              cantidad={p.cantidad}
              platilloId={p.platillo_id}
              delMenu={delMenu}
              precio={vigente ? p.subtotal_centavos / 100 : undefined}
              nota={p.notas}
              onAbrir={vigente ? onAbrirPlatillo : undefined}
              aviso={vigente ? undefined : <p className={estilos.noSeCobra}>(cancelado por el personal) · no se cobra</p>}
            />
          );
        })}
      </ul>
    </section>
  );
}

const suma = (partidas: Partida[]) => partidas.reduce((t, p) => t + (p.estado === 'vigente' ? p.subtotal_centavos : 0), 0);

/** Las otras órdenes, cada una con su paso; las mías se abren para ver qué traían (AC-12.7). */
function Otras({ modelo }: { modelo: ModeloDeComoVa }) {
  const { otras, mias } = modelo;
  if (otras.length === 0) return null;
  return (
    // `aria-atomic` sólo en el renglón de cada orden: al cambiar se lee «Orden 1 · Servida», no todo lo pedido.
    <section role="status" aria-atomic="false" data-como-va="otras" className={estilos.otras}>
      {otras.map((c) => {
        const partidas = mias?.filter((p) => p.ronda === c.secuencia) ?? [];
        const total = suma(partidas);
        const rotulo = (
          <span aria-atomic="true">
            <strong>Orden {c.secuencia}</strong> · {NOMBRE_DEL_ESTADO[c.estado]}
          </span>
        );
        if (partidas.length === 0) {
          return (
            <p key={c.id} className={`${estilos.compacta} ${estilos.sinAbrir}`}>
              {rotulo}
            </p>
          );
        }
        return (
          <details key={c.id} className={estilos.compacta}>
            <summary>
              {rotulo}
              <span className={estilos.precio}>
                {total > 0 && <span data-total="">{pesos(total / 100)}</span>}
                <Icono de="abajo" tamano={18} className={estilos.giro} />
              </span>
            </summary>
            <ul aria-label={`Lo que pediste en la orden ${c.secuencia}`}>
              {partidas.map((p) => (
                <li key={p.item_id} className={p.estado === 'vigente' ? undefined : estilos.cancelada}>
                  <span>
                    <span className={p.estado === 'vigente' ? undefined : estilos.tachado}>
                      {p.cantidad} × {p.nombre}
                    </span>
                    {p.estado !== 'vigente' && ' (cancelado por el personal)'}
                  </span>
                  <span>{p.estado === 'vigente' ? pesos(p.subtotal_centavos / 100) : 'no se cobra'}</span>
                </li>
              ))}
            </ul>
          </details>
        );
      })}
    </section>
  );
}

export interface PropsComoVaAbajo extends PropsLoPedido {
  /** Lleva al menú. */
  onPedir: () => void;
  /** Abre «Mi cuenta»: para cerrarla o, ya cerrada, para verla. */
  onCerrarCuenta: () => void;
  /** Abre la hoja de la campana, que es donde se llama al mesero. */
  onCampana: () => void;
  /** La cuenta que quedó en la mesa ya trae su «Llamar al mesero». */
  cuentaQuedo: boolean;
}

/** Lo que va después de la gente (lo recién enviado y las otras órdenes) y los botones de abajo. */
export function ComoVaAbajo({ modelo, delMenu, onAbrirPlatillo, onPedir, onCerrarCuenta, onCampana, cuentaQuedo }: PropsComoVaAbajo) {
  const { vista, cerrada, entregada, verComoVa } = modelo;
  // En Safari un toque no le da el foco al botón: sin esto, al cerrar la hoja la página saltaría al título (T-4.109).
  const llamar = (e: MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.focus({ preventScroll: true });
    onCampana();
  };
  let pie = null;
  if (cerrada) {
    pie = (
      <Boton ancho className={estilos.boton} onClick={onCerrarCuenta}>
        Mi cuenta
      </Boton>
    );
  } else if (vista === 'avisando') {
    pie = (
      <Boton ancho variante="dorado" className={estilos.boton} icono={<Icono de="olla" tamano={22} />} onClick={verComoVa}>
        Ver cómo va mi orden
      </Boton>
    );
  } else if (vista === 'va' && entregada) {
    pie = (
      <>
        <Boton ancho variante="secundario" className={estilos.boton} icono={<Icono de="mas" />} onClick={onPedir}>
          Pedir algo más
        </Boton>
        <Boton ancho variante="dorado" className={estilos.boton} icono={<Icono de="cuenta" />} onClick={onCerrarCuenta}>
          Cerrar mi cuenta
        </Boton>
      </>
    );
  } else if (vista === 'va') {
    pie = (
      <div className={estilos.dos}>
        {!cuentaQuedo && (
          <Boton variante="secundario" className={estilos.boton} icono={<Icono de="campana" />} onClick={llamar}>
            Llamar al mesero
          </Boton>
        )}
        <Boton variante="secundario" className={estilos.boton} icono={<Icono de="mas" />} onClick={onPedir}>
          Pedir algo más
        </Boton>
      </div>
    );
  }
  return (
    <>
      {vista === 'avisando' && <LoQuePedi modelo={modelo} titulo="Mi orden" delMenu={delMenu} onAbrirPlatillo={onAbrirPlatillo} />}
      {(vista === 'avisando' || vista === 'borrador') && <Otras modelo={modelo} />}
      {pie && <PieDePagina>{pie}</PieDePagina>}
    </>
  );
}

/** «En la mesa 7», sobre la gente, cuando los pasos van antes que ella. */
export function EncabezadoDeLaGente({ numeroMesa }: { numeroMesa: number }) {
  return <h2 className={estilos.subtitulo}>En la mesa {numeroMesa}</h2>;
}
