import { useId, useMemo, useState } from 'react';

import { lectorDe, type LoEscrito } from '../../compartido/alergenos/texto';
import { Boton, Ilustracion } from '../../compartido/componentes';
import { Pantalla, estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import type { Analitica } from '../analitica/cola';
import { Logo } from '../entrada/Bienvenida';
import { AvisoConexion, type AvisoSondeo } from '../entrada/AvisoConexion';
import { PantallaError } from '../entrada/PantallaError';
import { useFocoEnTitulo } from '../entrada/useFocoEnTitulo';
import { AVISO_ALERGENOS } from './avisos';
import { coincide, pajarDe } from './busqueda';
import {
  ALERGENOS_COMUNES,
  ETIQUETAS_COMUNES,
  cumpleFiltros,
  fraseDeLoQuitado,
  fueraDeLaLista,
  hayFiltros,
  opcionesDe,
  palabrasPorPreguntar,
  sinRepetir,
  totalFiltros,
  type AlmacenFiltros,
  type Filtros,
} from './filtros';
import { HojaFiltros } from './HojaFiltros';
import estilos from './Menu.module.css';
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
  /** «Mi mesa»; sin ella (todavía sólo se mira el menú) no hay a dónde volver. */
  onVolver?: () => void;
  /** Fuera del horario del restaurante (AC-42.26): se dice, el menú sigue a la vista y una llave vale igual. */
  cerrado?: boolean;
  /** Abre un platillo (T-2.6). Sin ella las tarjetas son de sólo lectura. */
  onAbrir?: (id: string) => void;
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

function MenuListo({ menu, controlador, mesa, aviso = null, onVolver, onAbrir, cerrado = false }: Omit<PropsMenuVista, 'controlador'> & { menu: MenuPublico; controlador: ControladorMenu }) {
  const titulo = useFocoEnTitulo();
  const idTop = useId();
  const { escrito, setEscrito, consulta, filtros, aplicarFiltros, limpiarTodo, cierres } = controlador;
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
    const alergenos = new Set<string>();
    const etiquetas = new Set<string>();
    let total = 0;
    for (const c of menu.categorias) {
      for (const p of c.platillos) {
        porId.set(p.id, { platillo: p, pajar: pajarDe(p.nombre, p.descripcion) });
        // Opciones del filtro, no claves: «nueces» y «almendra» son una sola.
        p.alergenos.forEach((a) => opcionesDe(a).forEach((o) => alergenos.add(o)));
        p.etiquetas.forEach((t) => etiquetas.add(t));
        total += 1;
      }
    }
    return { porId, alergenos, etiquetas, total };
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
  const alergenosOpciones = useMemo(() => sinRepetir(unir(ALERGENOS_COMUNES, indice.alergenos, filtros.alergenos)), [indice, filtros]);
  /** Los alérgenos descartados, en el orden de la hoja de filtros y no en el que se tocaron. */
  const descartados = useMemo(
    () => [...filtros.alergenos].sort((a, b) => alergenosOpciones.indexOf(a) - alergenosOpciones.indexOf(b)),
    [filtros, alergenosOpciones],
  );
  // Cada texto se lee una vez por menú, con el primer filtro: después sólo se busca en lo leído. Un filtro puesto en otra
  // carta puede traer un alérgeno que aquí nadie marcó.
  const propias = JSON.stringify(fueraDeLaLista([...indice.alergenos, ...filtros.alergenos]));
  const escritos = useMemo(() => ({ leer: lectorDe(JSON.parse(propias) as string[]), de: new Map<string, LoEscrito>() }), [indice, propias]);
  const porPreguntar = useMemo(() => {
    const palabras = new Map<string, string[]>();
    if (descartados.length === 0) return palabras;
    for (const [id, { platillo }] of indice.porId) {
      const escrito = escritos.de.get(id) ?? escritos.leer([platillo.nombre, platillo.descripcion]);
      escritos.de.set(id, escrito);
      const suyas = palabrasPorPreguntar(escrito, platillo.alergenos, descartados);
      // Sin nada que preguntar no se le pasa nada: la tarjeta es `memo` y no se vuelve a pintar.
      if (suyas.length > 0) palabras.set(id, suyas);
    }
    return palabras;
  }, [indice, escritos, descartados]);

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
          {onVolver && (
            <Boton variante="secundario" compacto onClick={onVolver}>
              Mi mesa
            </Boton>
          )}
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
                <TarjetaPlatillo platillo={p} variante="destacado" onAbrir={onAbrir} prioridad />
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
                <TarjetaPlatillo platillo={p} onAbrir={onAbrir} prioridad={p.id === idPrimeraFoto} porPreguntar={porPreguntar.get(p.id)} />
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

