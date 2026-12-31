import { useCallback, useId, useMemo, useRef, useState, type ReactNode } from 'react';

import { Boton, Ilustracion } from '../../compartido/componentes';
import { Pantalla, estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import type { Analitica } from '../analitica/cola';
import { Logo } from '../entrada/Bienvenida';
import { AvisoConexion, type AvisoSondeo } from '../entrada/AvisoConexion';
import { PantallaError } from '../entrada/PantallaError';
import { useFocoEnTitulo } from '../entrada/useFocoEnTitulo';
import type { ControladorOrden } from '../orden/useOrden';
import { AVISO_ALERGENOS } from './avisos';
import { coincide, pajarDe } from './busqueda';
import { cuantosLlevo } from './cuantosLlevo';
import {
  ETIQUETAS_COMUNES,
  cumpleFiltros,
  fraseDeLoQuitado,
  hayFiltros,
  totalFiltros,
  type AlmacenFiltros,
  type Filtros,
} from './filtros';
import { HojaFiltros } from './HojaFiltros';
import estilos from './Menu.module.css';
import { PieDelMenu } from './PieDelMenu';
import { servicioMenuReal, type MenuPublico, type PlatilloPublico, type ServicioMenu } from './servicioMenu';
import { TarjetaPlatillo } from './TarjetaPlatillo';
import { useControladorMenu, type ControladorMenu } from './useControladorMenu';

export { ESPERA_BUSQUEDA_MS } from './useControladorMenu';

export interface PropsMenuVista {
  controlador: ControladorMenu;
  /** Número de la mesa en la que está el comensal; `null` cuando se ve la copia guardada sin haber entrado a la mesa. */
  mesa: number | null;
  /** El último sondeo de la mesa falló (`useEntrada`): se avisa sin tapar la lista. */
  aviso?: AvisoSondeo;
  /** La campana del encabezado (`llamar/Campana`); sin ella (todavía sólo se mira el menú) no hay a quién llamar (A14). */
  campana?: ReactNode;
  /**
   * Para el «+» de cada tarjeta: mi orden o, sin mesa, lo armado en este teléfono; por qué ahora no se agrega (`null`: sí
   * se puede), y si mi cuenta ya se cerró.
   */
  pedir?: { controlador: ControladorOrden; noSeAgrega: string | null; cuentaCerrada: boolean };
  /** Fuera del horario del restaurante (AC-42.26): se dice, el menú sigue a la vista y una llave vale igual. */
  cerrado?: boolean;
  /** Abre un platillo (T-2.6). Sin ella las tarjetas son de sólo lectura. */
  onAbrir?: (id: string) => void;
  /** «Mis ajustes» al pie del menú (AC-48.9). */
  onAjustes?: () => void;
}

export interface PropsMenu extends Omit<PropsMenuVista, 'controlador'> {
  /** `sesion.restaurante.slug`. */
  slug: string;
  /** Pruebas y capturas inyectan el servicio simulado. */
  servicio?: ServicioMenu;
  analitica?: Analitica;
  almacen?: AlmacenFiltros;
}

/** El menú con su propio estado: para pruebas y capturas. La app usa `MenuVista` con el controlador de `SesionMesa`. */
export function Menu({ slug, servicio = servicioMenuReal, analitica, almacen, ...resto }: PropsMenu) {
  const controlador = useControladorMenu({ slug, servicio, analitica, almacen });
  return <MenuVista controlador={controlador} {...resto} />;
}

/** `/m/:codigo/menu`: el menú del restaurante, con búsqueda y filtros locales. */
export function MenuVista({ controlador, ...resto }: PropsMenuVista) {
  const { estado, reintentar } = controlador;
  if (estado.fase === 'cargando') return <EsqueletoMenu />;
  if (estado.fase === 'error') {
    return <PantallaError clase={estado.clase} reintentarEn={estado.reintentarEn} onReintentar={reintentar} />;
  }
  return <MenuListo menu={estado.menu} controlador={controlador} {...resto} />;
}

function EsqueletoMenu() {
  return (
    <Pantalla>
      <div className={estilos.esqueleto} role="status" aria-live="polite">
        <span className={estilos.soloLectores}>Preparando el menú…</span>
        <div className={`${estilos.bloque} ${estilos.bloqueTitulo}`} aria-hidden="true" />
        <div className={`${estilos.bloque} ${estilos.bloqueBuscador}`} aria-hidden="true" />
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className={`${estilos.bloque} ${estilos.bloqueFila}`} aria-hidden="true" />
        ))}
      </div>
    </Pantalla>
  );
}

interface Indexado {
  platillo: PlatilloPublico;
  pajar: string;
}

function unir(comunes: string[], presentes: Iterable<string>, elegidos: string[]): string[] {
  return [...new Set([...comunes, ...presentes, ...elegidos])];
}

function MenuListo({ menu, controlador, mesa, aviso = null, campana, onAbrir, onAjustes, pedir, cerrado = false }: Omit<PropsMenuVista, 'controlador'> & { menu: MenuPublico; controlador: ControladorMenu }) {
  const titulo = useFocoEnTitulo();
  const idTop = useId();
  const { escrito, setEscrito, consulta, filtros, aplicarFiltros, limpiarTodo, alergenosOpciones, descartados, porPreguntar: porPreguntarDe, cierres } = controlador;
  const [hojaAbierta, setHojaAbierta] = useState(false);
  // Se ajusta al pintar, no en un efecto: la hoja de filtros se va en el mismo paso en que entra la de la cuenta (si se
  // fuera después, devolvería el foco y quitaría el `inert` que acaba de poner la nueva).
  const [cierresVistos, setCierresVistos] = useState(cierres);
  if (cierres !== cierresVistos) {
    setCierresVistos(cierres);
    setHojaAbierta(false);
  }

  // El texto de cada platillo se normaliza una sola vez por menú cargado.
  const indice = useMemo(() => {
    const porId = new Map<string, Indexado>();
    const etiquetas = new Set<string>();
    let total = 0;
    for (const c of menu.categorias) {
      for (const p of c.platillos) {
        porId.set(p.id, { platillo: p, pajar: pajarDe(p.nombre, p.descripcion) });
        p.etiquetas.forEach((t) => etiquetas.add(t));
        total += 1;
      }
    }
    return { porId, etiquetas, total };
  }, [menu]);

  /** Los platillos que pasan los filtros y la búsqueda dados. */
  const visiblesCon = useMemo(
    () => (f: Filtros, q: string | null) => {
      const ids = new Set<string>();
      for (const [id, { platillo, pajar }] of indice.porId) {
        if (cumpleFiltros(platillo, f) && (q === null || coincide(pajar, q))) ids.add(id);
      }
      return ids;
    },
    [indice],
  );
  const visibles = useMemo(() => visiblesCon(filtros, consulta), [visiblesCon, filtros, consulta]);
  const porPreguntar = useMemo(() => {
    const frases = new Map<string, string[]>();
    if (descartados.length === 0) return frases;
    for (const [id, { platillo }] of indice.porId) {
      const suyas = porPreguntarDe(platillo);
      // Sin nada que preguntar no se le pasa nada: la tarjeta es `memo` y no se vuelve a pintar.
      if (suyas.length > 0) frases.set(id, suyas);
    }
    return frases;
  }, [indice, descartados, porPreguntarDe]);

  // AC-50.3: con la orden confirmada, la cuenta cerrada o sin red y sin mesa no hay «+». Agotado, lo decide la tarjeta.
  const seAgrega = pedir !== undefined && pedir.noSeAgrega === null && !pedir.cuentaCerrada && !pedir.controlador.confirmando && pedir.controlador.orden?.estado !== 'confirmada';
  const cuantos = seAgrega ? cuantosLlevo(pedir.controlador) : null;
  // La tarjeta es `memo`: recibe funciones que no cambian, aunque `pedir` y `onAbrir` sean otros en cada pintado.
  const pedirRef = useRef(pedir);
  pedirRef.current = pedir;
  const abrirRef = useRef(onAbrir);
  abrirRef.current = onAbrir;
  const abrir = useCallback((id: string) => abrirRef.current?.(id), []);
  const onMas = useCallback((id: string, precio: number) => void pedirRef.current?.controlador.agregarUno(id, precio), []);
  const onMenos = useCallback((id: string, precio: number) => void pedirRef.current?.controlador.quitarUno(id, precio), []);

  function aplicar(nuevos: Filtros) {
    setHojaAbierta(false);
    aplicarFiltros(nuevos);
  }

  function irA(idCategoria: string) {
    const destino = document.getElementById(`categoria-${idCategoria}`);
    const reducido = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    destino?.scrollIntoView?.({ behavior: reducido ? 'auto' : 'smooth', block: 'start' });
  }

  const activo = consulta !== null || hayFiltros(filtros);
  const categorias = menu.categorias
    .map((c) => ({ ...c, platillos: c.platillos.filter((p) => visibles.has(p.id)) }))
    .filter((c) => c.platillos.length > 0);
  // El «Top 3» es del menú completo: con una búsqueda o un filtro activo se esconde (si no, repetiría lo
  // que ya está en la lista). Un platillo descartado por alérgeno tampoco aparece arriba.
  const destacados = activo ? [] : menu.destacados.map((id) => indice.porId.get(id)?.platillo).filter((p): p is PlatilloPublico => !!p && visibles.has(p.id));
  // Fotos de la primera pantalla (`eager` + `fetchpriority="high"`). Con el «Top 3» a la vista sólo llevan prioridad
  // sus fotos (la lista queda bajo el pliegue); sin él (búsqueda, filtro o carta sin destacados), la primera foto de la
  // lista, y sólo si está entre las primeras 4 tarjetas: una foto lejos del pliegue no debe quitarle ancho de banda
  // a lo que sí se ve.
  const idPrimeraFoto =
    destacados.length > 0
      ? null
      : (categorias
          .flatMap((c) => c.platillos)
          .slice(0, 4)
          .find((p) => p.imagen_tipo === 'foto' && p.foto_thumb_url)?.id ?? null);
  const conteo = visibles.size === 0 ? 'Sin resultados' : visibles.size === 1 ? '1 platillo' : `${visibles.size} platillos`;
  const frase = descartados.length > 0 && visibles.size > 0 ? fraseDeLoQuitado(descartados) : '';
  const etiquetasOpciones = unir(ETIQUETAS_COMUNES, indice.etiquetas, filtros.etiquetas);

  return (
    <Pantalla llega>
      <header className={e.encabezado}>
        <div className={estilos.cabecera}>
          <div className={estilos.marca}>
            <Logo nombre={menu.restaurante.nombre} url={menu.restaurante.logo_url} />
            {mesa !== null && <p className={e.sobretitulo}>Mesa {mesa}</p>}
          </div>
          {campana}
        </div>
        <h1 ref={titulo} tabIndex={-1} className={`${e.titulo} ${estilos.titulo}`}>
          {menu.restaurante.nombre}
        </h1>
      </header>

      <AvisoConexion aviso={aviso} />
      {cerrado && (
        <p className={estilos.cerrado} role="status">
          Ahora estamos cerrados. Puedes ver el menú; para pedir desde tu teléfono, tu mesero te da la entrada a tu mesa.
        </p>
      )}

      {indice.total > 0 && (
        <div className={estilos.herramientas}>
          <div className={estilos.buscador}>
            <input
              type="search"
              className={estilos.campo}
              aria-label="Buscar en el menú"
              placeholder="Buscar un platillo"
              value={escrito}
              maxLength={80}
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="search"
              onChange={(ev) => setEscrito(ev.target.value)}
            />
            {escrito && (
              <button type="button" className={estilos.borrar} aria-label="Borrar la búsqueda" onClick={() => setEscrito('')}>
                <span aria-hidden="true">×</span>
              </button>
          )}
          </div>
          <Boton
            variante={hayFiltros(filtros) ? 'primario' : 'secundario'}
            onClick={() => setHojaAbierta(true)}
            aria-label={hayFiltros(filtros) ? `Filtros, ${totalFiltros(filtros)} activos` : 'Filtros'}
          >
            Filtros{hayFiltros(filtros) ? ` · ${totalFiltros(filtros)}` : ''}
          </Boton>
        </div>

      )}

      {/* AC-05.3: siempre a la vista, en cada estado del menú, y sin forma de cerrarlo. */}
      <p className={estilos.aviso}>{AVISO_ALERGENOS}</p>

      {indice.total > 0 && (
        <p className={estilos.conteo}>
          <span role="status" aria-live="polite">
            {activo ? conteo : ''}
          </span>
          {frase && '. '}
          {/* AC-47.2: en su propia zona. El número cambia con cada letra que se busca y la frase no se vuelve a leer. */}
          <span className={estilos.conteoFrase} aria-live="polite" aria-atomic="true">
            {frase}
          </span>
        </p>
      )}

      {indice.total === 0 && <p className={e.texto}>Este menú todavía no tiene platillos. Pide la carta al personal.</p>}

      {destacados.length > 0 && (
        <section aria-labelledby={idTop} className={estilos.seccion}>
          <h2 id={idTop} className={estilos.topTitulo}>
            Top 3 del chef
          </h2>
          <ul className={estilos.carrusel}>
            {destacados.map((p) => (
              <li key={p.id} className={estilos.itemDestacado}>
                <TarjetaPlatillo platillo={p} variante="destacado" onAbrir={onAbrir && abrir} prioridad />
              </li>
            ))}
          </ul>
        </section>
      )}

      {categorias.length > 1 && (
        <nav aria-label="Categorías" className={estilos.categorias}>
          {categorias.map((c) => (
            <button key={c.id} type="button" className={estilos.categoriaBoton} onClick={() => irA(c.id)}>
              {c.nombre}
            </button>
          ))}
        </nav>
      )}

      {categorias.map((c) => (
        <section key={c.id} id={`categoria-${c.id}`} aria-labelledby={`titulo-${c.id}`} className={estilos.categoria}>
          <h2 id={`titulo-${c.id}`} className={estilos.categoriaTitulo}>
            {c.nombre}
          </h2>
          <ul className={estilos.lista}>
            {c.platillos.map((p) => (
              <li key={p.id}>
                <TarjetaPlatillo
                  platillo={p}
                  onAbrir={onAbrir && abrir}
                  prioridad={p.id === idPrimeraFoto}
                  porPreguntar={porPreguntar.get(p.id)}
                  enOrden={cuantos?.get(p.id) ?? 0}
                  onMas={cuantos ? onMas : undefined}
                  onMenos={cuantos ? onMenos : undefined}
                />
              </li>
            ))}
          </ul>
        </section>
      ))}

      {indice.total > 0 && visibles.size === 0 && (
        <div className={estilos.vacio}>
          <span className={estilos.vacioIlustracion}>
            <Ilustracion clave="general" />
          </span>
          <p className={e.texto}>
            {consulta !== null && !hayFiltros(filtros)
              ? `No encontramos platillos con «${escrito.trim()}».`
              : 'No hay platillos con esa búsqueda y esos filtros.'}
          </p>
          <Boton variante="secundario" onClick={limpiarTodo}>
            {hayFiltros(filtros) ? 'Quitar búsqueda y filtros' : 'Ver todo el menú'}
          </Boton>
        </div>
      )}

      <PieDelMenu restaurante={menu.restaurante} onAjustes={onAjustes} />

      <HojaFiltros
        abierta={hojaAbierta}
        filtros={filtros}
        alergenos={alergenosOpciones}
        etiquetas={etiquetasOpciones}
        contar={(f) => visiblesCon(f, consulta).size}
        onAplicar={aplicar}
        onCerrar={() => setHojaAbierta(false)}
      />
    </Pantalla>
  );
}

