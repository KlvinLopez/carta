import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useLocation, useNavigate, type NavigateOptions } from 'react-router-dom';

import { ESPERA_TRAS_CRECER_MS } from './esperas';

/** Lo que se abre bajo la dirección de la mesa: el menú y, encima de él, un platillo, «Mi mesa» o «Mi cuenta». */
export type Capa = 'menu' | 'platillo' | 'orden' | 'cuenta';
const CAPAS: readonly string[] = ['menu', 'platillo', 'orden', 'cuenta'];

/** Qué hay debajo de esta entrada del historial, de abajo arriba. Lo escribe quien abre; mal formado o de otra versión, nada. */
function debajoDe(estado: unknown): Capa[] {
  if (typeof estado !== 'object' || estado === null) return [];
  const { debajo, desdeMenu } = estado as { debajo?: unknown; desdeMenu?: unknown };
  if (Array.isArray(debajo) && debajo.every((c) => CAPAS.includes(c as string))) return debajo as Capa[];
  return desdeMenu === true ? ['menu'] : []; // una pestaña abierta con la versión de antes
}

/** Cuántos pasos atrás está esa capa; `null` si no está (un enlace directo). */
function pasosHasta(debajo: Capa[], capa: Capa): number | null {
  const i = debajo.lastIndexOf(capa);
  return i < 0 ? null : debajo.length - i;
}

function capaDe(base: string, ruta: string): Capa | null {
  if (!ruta.startsWith(`${base}/`)) return null;
  const primero = ruta.slice(base.length + 1).split('/')[0]!.toLowerCase(); // el router tampoco distingue mayúsculas
  return CAPAS.includes(primero) ? (primero as Capa) : null;
}

/**
 * Las páginas de la mesa son direcciones (T-4.147): «atrás» del teléfono las cierra y recargar las vuelve a abrir. Cada entrada
 * del historial dice qué hay debajo, así que volver es **regresar** a lo que ya estaba (el menú, donde se dejó) y no apilar otra
 * vez lo mismo; con un enlace directo no hay a dónde regresar y se sustituye.
 *
 * Todo lee la dirección de ahora, no la de cuando se pintó: quien espera una respuesta puede volver con la persona en otra página.
 */
export function usePaginas(base: string) {
  const navigate = useNavigate();
  const ubicacion = useLocation();
  const capa = capaDe(base, ubicacion.pathname);
  const ahora = { capa, debajo: debajoDe(ubicacion.state), clave: ubicacion.key };
  const vigente = useRef(ahora);
  useLayoutEffect(() => {
    vigente.current = ahora;
  });

  // El cambio de página tarda en pintarse: el segundo toque de un doble toque caería en el mismo botón y abriría otra encima.
  // En cuanto llega, deja de contar: quien regresa y toca otro platillo enseguida lo abre.
  const saliendoHasta = useRef(0);
  /**
   * Hay un cambio de página pedido que aún no llega: regresar tarda, y lo que dice `vigente` ya no es donde está el historial.
   * Quien no lo espere y regrese otra vez se sale de Carta.
   */
  const enCamino = useRef(false);
  useLayoutEffect(() => {
    saliendoHasta.current = 0;
    enCamino.current = false;
  }, [ubicacion]);
  const ir = useCallback(
    (a: string | number, opciones?: NavigateOptions) => {
      enCamino.current = true;
      if (typeof a === 'number') navigate(a);
      else navigate(a, opciones);
    },
    [navigate],
  );
  // «Atrás» del teléfono: el historial ya se movió y la pantalla todavía no.
  useEffect(() => {
    const alRegresar = () => {
      const clave = (window.history.state as { key?: string } | null)?.key ?? 'default';
      if (clave !== vigente.current.clave) enCamino.current = true;
    };
    window.addEventListener('popstate', alRegresar);
    return () => window.removeEventListener('popstate', alRegresar);
  }, []);
  const yaVa = useCallback(() => {
    if (Date.now() < saliendoHasta.current) return true;
    saliendoHasta.current = Date.now() + ESPERA_TRAS_CRECER_MS;
    return false;
  }, []);

  /** Sin entrada propia en el historial: ocupa el lugar de lo que hay ahora. */
  const sustituir = useCallback(
    (a: Capa) => {
      const { debajo } = vigente.current;
      ir(`${base}/${a}`, { replace: true, state: a === 'menu' ? null : { debajo } });
    },
    [base, ir],
  );
  const abrir = useCallback(
    (a: 'orden' | 'cuenta' | { platillo: string }) => {
      const { capa: actual, debajo } = vigente.current;
      const destino = typeof a === 'string' ? a : 'platillo';
      if (actual === destino && destino !== 'platillo') return;
      if (yaVa()) return;
      const pasos = destino === 'platillo' ? null : pasosHasta(debajo, destino);
      if (pasos !== null) return ir(-pasos);
      ir(typeof a === 'string' ? `${base}/${a}` : `${base}/platillo/${a.platillo}`, { state: { debajo: actual === null ? [] : [...debajo, actual] } });
    },
    [base, ir, yaVa],
  );
  /** La flecha: al menú o, desde la cuenta, a «Mi mesa». */
  const volver = useCallback(
    (a: 'menu' | 'orden' = 'menu') => {
      const { capa: actual, debajo } = vigente.current;
      if (actual === a || yaVa()) return;
      const pasos = pasosHasta(debajo, a);
      if (pasos !== null) ir(-pasos);
      else sustituir(a);
    },
    [ir, sustituir, yaVa],
  );

  /** La cuenta espera a que llegue el cambio de página que va en camino. */
  const abrirAlLlegar = useRef(false);
  /**
   * La cuenta que se abre sola (AC-29.19) en lugar de lo que haya encima del menú: «atrás» lleva al menú, no a una orden que
   * ya no se puede pedir. Con más de una página encima se regresa primero al menú. Si la persona ya iba a otra página, se
   * decide al llegar, con lo que haya entonces.
   */
  const ponerLaCuenta = useCallback(() => {
    if (enCamino.current) {
      abrirAlLlegar.current = true;
      return;
    }
    const { capa: actual, debajo } = vigente.current;
    if (actual === 'cuenta') return;
    const pasos = pasosHasta(debajo, 'menu');
    if (pasos !== null && pasos > 1) {
      abrirAlLlegar.current = true;
      ir(-pasos);
    } else if (actual === 'orden' || actual === 'platillo') sustituir('cuenta');
    else ir(`${base}/cuenta`, { state: { debajo: actual === null ? [] : [actual] } });
  }, [base, ir, sustituir]);
  useEffect(() => {
    if (!abrirAlLlegar.current) return;
    abrirAlLlegar.current = false;
    ponerLaCuenta();
  }, [ubicacion, ponerLaCuenta]);

  return useMemo(
    () => ({
      capa,
      /** «Mi mesa» o «Mi cuenta» a la vista. */
      enPagina: capa === 'orden' || capa === 'cuenta',
      abrir,
      volver,
      ponerLaCuenta,
      /** La mesa cambió o se acabó: si había una página, queda el menú en su lugar. */
      quitar: () => {
        if (vigente.current.capa === 'orden' || vigente.current.capa === 'cuenta') sustituir('menu');
      },
      /** La que se ve ahora, para quien contesta después de esperar. */
      ahora: () => vigente.current.capa,
    }),
    [capa, abrir, volver, ponerLaCuenta, sustituir],
  );
}

export type Paginas = ReturnType<typeof usePaginas>;
