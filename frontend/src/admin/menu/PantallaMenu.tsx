import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { Boton, Chip } from '../../compartido/componentes';
import { clasesBoton } from '../../compartido/componentes/Boton';
import { estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import { useSesion } from '../acceso/Sesion';
import { EstadoVacio } from '../armazon/EstadoVacio';
import { useRestauranteActivo, type Restaurante } from '../armazon/RestauranteActivo';
import { TarjetaResumen } from '../resumen/TarjetaResumen';
import { crearServicioResumen } from '../resumen/servicio';
import { CLAVE_SIN_CATEGORIA, GrupoCategoria } from './GrupoCategoria';
import { HojaBaja } from './HojaBaja';
import { LimiteMenu } from './LimiteMenu';
import { PorRevisar } from './PorRevisar';
import { EditorPlatillo } from './EditorPlatillo';
import { AvisoCerrable, AvisoDelPlatillo, SinComprobar } from './SinComprobar';
import c from './Menu.module.css';
import { crearServicioMenu, type ServicioMenu } from './servicio';
import { claveBusqueda, TOPES_MENU, type Categoria, type Platillo } from './tipos';
import { useFilasMovidas, type Bloque } from './useFilasMovidas';
import { useFocoAlIrse } from './useFocoAlIrse';
import { notaDe } from './useInterruptores';
import { useMenu } from './useMenu';

/** Con más platillos que esto, la pantalla arranca con las categorías cerradas salvo la primera. */
const UMBRAL_COLAPSAR = 60;

type Vista = 'activos' | 'bajas';

interface Grupo {
  categoriaId: string | null;
  nombre: string;
  filas: Platillo[];
}

function agrupar(categorias: Categoria[], platillos: Platillo[]): Grupo[] {
  const conocidas = new Set(categorias.map((x) => x.id));
  const grupos: Grupo[] = categorias.map((x) => ({
    categoriaId: x.id,
    nombre: x.activa ? x.nombre : `${x.nombre} (inactiva)`,
    filas: platillos.filter((p) => p.categoria_id === x.id),
  }));
  grupos.push({
    categoriaId: null,
    nombre: 'Sin categoría',
    filas: platillos.filter((p) => !p.categoria_id || !conocidas.has(p.categoria_id)),
  });
  return grupos.filter((g) => g.filas.length > 0);
}

/** Buscando, todas las categorías están abiertas. */
const estaAbierto = (g: Grupo, busqueda: string, cerradas: ReadonlySet<string> | null) =>
  !!busqueda || !cerradas?.has(g.categoriaId ?? CLAVE_SIN_CATEGORIA);

/** Nada se abrió encima y el foco sigue en la fila de ese platillo, o en ningún sitio: la persona sigue esperando su hoja. */
function sigueEsperando(id: string): boolean {
  const foco = document.activeElement;
  const enOtraParte = foco && foco !== document.body && foco.closest<HTMLElement>('[data-fila]')?.dataset.id !== id;
  return !enOtraParte && !document.querySelector('[role="dialog"]');
}

interface PropsPantallaMenu {
  servicio: ServicioMenu;
  restaurante: Restaurante;
  /** La tarjeta con las cuentas de hoy y de la semana (T-4.6): el menú es el inicio del panel. */
  resumen?: ReactNode;
}

export function PantallaMenuConServicio({ servicio, restaurante, resumen }: PropsPantallaMenu) {
  const menu = useMenu(servicio, restaurante.id);
  const [busqueda, setBusqueda] = useState('');
  const [vista, setVista] = useState<Vista>('activos');
  const [editando, setEditando] = useState<{ id: string | null; categoria: string | null } | null>(null);
  const [aBaja, setABaja] = useState<string | null>(null);
  const [cerradas, setCerradas] = useState<ReadonlySet<string> | null>(null);

  const { platillos, categorias } = menu;
  const activos = useMemo(() => platillos.filter((p) => p.activo), [platillos]);
  const bajas = useMemo(() => platillos.filter((p) => !p.activo), [platillos]);
  const enOrden = useMemo(() => agrupar(categorias, activos).flatMap((g) => g.filas), [activos, categorias]);
  const q = claveBusqueda(busqueda);

  const grupos = useMemo(() => {
    const base = vista === 'activos' ? activos : bajas;
    const filtrados = q ? base.filter((p) => claveBusqueda(p.nombre).includes(q)) : base;
    return agrupar(categorias, filtrados);
  }, [activos, bajas, categorias, q, vista]);

  // Carga grande: sólo la primera categoría arranca abierta (el usuario abre las demás o busca).
  const listo = menu.estado.tipo === 'listo';
  useEffect(() => {
    if (!listo || cerradas !== null) return;
    if (activos.length <= UMBRAL_COLAPSAR) {
      setCerradas(new Set());
      return;
    }
    const ordenadas = agrupar(categorias, activos);
    setCerradas(new Set(ordenadas.slice(1).map((g) => g.categoriaId ?? CLAVE_SIN_CATEGORIA)));
  }, [listo, cerradas, activos, categorias]);

  const alternar = useCallback((clave: string) => {
    setCerradas((previas) => {
      const siguientes = new Set(previas ?? []);
      if (siguientes.has(clave)) siguientes.delete(clave);
      else siguientes.add(clave);
      return siguientes;
    });
  }, []);

  const { reordenar, comprobar, hayQueComprobar } = menu;
  const { poner, reintentar, cerrarNota } = menu.interruptores;
  /** El platillo cuya hoja espera a saber cómo quedó. La referencia, porque quien terminó de leer pregunta si todavía es ése. */
  const [abriendo, setAbriendo] = useState<string | null>(null);
  const porAbrir = useRef<string | null>(null);
  /** El que se tocó y no se abrió, porque no se pudo ver cómo quedó. */
  const [noAbrio, setNoAbrio] = useState<string | null>(null);
  const editar = useCallback(
    async (id: string) => {
      setNoAbrio(null);
      const espera = hayQueComprobar(id);
      porAbrir.current = espera ? id : null;
      setAbriendo(porAbrir.current);
      if (espera) {
        const alDia = await comprobar(id);
        if (porAbrir.current !== id) return; // entretanto se abrió otra
        porAbrir.current = null;
        setAbriendo(null);
        if (!alDia) return setNoAbrio(id);
        if (!sigueEsperando(id)) return;
      }
      setEditando({ id, categoria: null });
    },
    [comprobar, hayQueComprobar],
  );
  const agregar = () => {
    porAbrir.current = null;
    setAbriendo(null);
    setEditando({ id: null, categoria: null });
  };
  /** Con todo cerrado o buscando otra cosa, la fila de un platillo no está: lo que tenga que decir sale arriba. */
  const aLaVista = useMemo(
    () => new Set(grupos.filter((g) => estaAbierto(g, q, cerradas)).flatMap((g) => g.filas.map((p) => p.id))),
    [cerradas, grupos, q],
  );
  const { notas } = menu.interruptores;
  const sueltos = useMemo(
    () =>
      platillos.flatMap(({ id, nombre }) => {
        const nota = aLaVista.has(id) ? undefined : notaDe(notas, id);
        return nota ? [{ id, nombre, nota }] : [];
      }),
    [aLaVista, notas, platillos],
  );
  const mostrarAyuda = vista === 'activos' && !q && grupos.some((g) => g.filas.length > 1);
  /** Los avisos de arriba, y lo que dicen: de eso depende su alto. */
  const arriba = useMemo(
    (): Bloque[] => [
      ...[...menu.sinComprobar].map(([id, texto]) => ({ clave: `sin comprobar ${id}`, alto: texto })),
      ...sueltos.map(({ id, nota }) => ({ clave: `suelto ${id}`, alto: nota.texto })),
      ...(menu.aviso ? [{ clave: 'aviso', alto: menu.aviso }] : []),
    ],
    [menu.aviso, menu.sinComprobar, sueltos],
  );
  const bloques = useMemo(
    (): Bloque[] => [
      ...arriba,
      ...(mostrarAyuda ? [{ clave: 'ayuda' }] : []),
      ...grupos.flatMap((g) => [
        { clave: `grupo ${g.categoriaId ?? CLAVE_SIN_CATEGORIA}` },
        ...(estaAbierto(g, q, cerradas) ? g.filas.map(({ id }) => ({ clave: id, fila: id, alto: notaDe(notas, id)?.texto })) : []),
      ]),
    ],
    [arriba, cerradas, grupos, mostrarAyuda, notas, q],
  );
  /** Cuántas veces movió un platillo: ese orden lo puso la persona. */
  const [movidos, setMovidos] = useState(0);
  const { seMovio, seMovieronTodas } = useFilasMovidas(
    bloques,
    JSON.stringify([menu.estado.tipo, vista, q, cerradas && [...cerradas], movidos]),
  );
  const refVistas = useRef<HTMLDivElement>(null);
  const focoDeArriba = useFocoAlIrse(() => refVistas.current?.querySelector<HTMLElement>('[aria-pressed="true"]'));
  const acciones = useMemo(
    () => ({
      alEditar: (id: string) => void editar(id),
      alDisponible: (id: string, valor: boolean, conDedo: boolean) => {
        if (!(conDedo && seMovio(id))) void poner(id, 'disponible', valor);
      },
      // Dar de baja pide confirmación; reactivar no (no destruye nada).
      alActivo: (id: string, valor: boolean, conDedo: boolean) => {
        if (conDedo && seMovio(id)) return;
        if (valor) void poner(id, 'activo', true);
        else setABaja(id);
      },
      alReintentar: reintentar,
      alCerrarNota: cerrarNota,
    }),
    [cerrarNota, editar, poner, reintentar, seMovio],
  );
  const reordenarGrupo = useMemo(() => {
    const porCategoria = new Map<string, (ids: string[], agrupar: boolean) => void>();
    return (clave: string, categoriaId: string | null) => {
      let fn = porCategoria.get(clave);
      if (!fn) {
        fn = (ids: string[], agrupar: boolean) => {
          setMovidos((n) => n + 1);
          reordenar(categoriaId, ids, agrupar);
        };
        porCategoria.set(clave, fn);
      }
      return fn;
    };
  }, [reordenar]);

  const enEdicion = editando?.id ? (platillos.find((p) => p.id === editando.id) ?? null) : null;
  const platilloABaja = aBaja ? (platillos.find((p) => p.id === aBaja) ?? null) : null;

  // En los tres estados va en el mismo lugar: la tarjeta no se desmonta (ni vuelve a leer) cuando llega el menú.
  const encabezado = (
    <>
      <header className={e.encabezado}>
        <p className={e.sobretitulo}>{restaurante.nombre}</p>
        <h1 className={e.titulo}>Menú</h1>
      </header>
      {resumen}
    </>
  );

  if (menu.estado.tipo === 'cargando') {
    return (
      <>
        {encabezado}
        <div className={e.centrado} role="status" aria-live="polite">
          <div className={e.espera} aria-hidden="true" />
          <p className={e.texto}>Cargando tu carta…</p>
        </div>
      </>
    );
  }
  if (menu.estado.tipo === 'error') {
    return (
      <>
        {encabezado}
        <EstadoVacio
          glifo="!"
          titulo="No pudimos cargar tu carta"
          accion={<Boton onClick={menu.reintentar}>Reintentar</Boton>}
        >
          {menu.estado.mensaje}
        </EstadoVacio>
      </>
    );
  }

  const sinNada = platillos.length === 0;

  // También con la carta vacía: el primer platillo es el que más se agrega con mala señal.
  const avisos = arriba.length > 0 && (
    <div className={c.avisos} {...focoDeArriba}>
      {[...menu.sinComprobar].map(([id, texto]) => (
        <SinComprobar key={id} texto={texto} alReintentar={() => menu.comprobar(id)} />
      ))}
      {sueltos.map(({ id, nombre, nota }) => (
        <AvisoDelPlatillo
          key={`suelto ${id}`}
          suelto
          nombre={nombre}
          nota={nota}
          alReintentar={() => reintentar(id)}
          alCerrar={() => cerrarNota(id, nota.texto)}
        />
      ))}
      {menu.aviso && <AvisoCerrable texto={menu.aviso} alCerrar={menu.descartarAviso} />}
    </div>
  );

  return (
    <>
      {encabezado}
      {sinNada && avisos}
      {sinNada ? (
        <EstadoVacio
          glifo="M"
          titulo="Tu carta aparecerá aquí"
          accion={
            <div className={c.accionesVacio}>
              <Link to="/admin/alta" className={clasesBoton({ ancho: true })}>
                Importar mi carta en PDF
              </Link>
              <Boton variante="secundario" ancho onClick={agregar}>
                Agregar un platillo
              </Boton>
            </div>
          }
        >
          Sube tu carta en PDF y la convertimos en un menú visual, o agrega tus platillos uno por uno. Nada entra sin que lo confirmes.
        </EstadoVacio>
      ) : (
        <div className={c.pantalla}>
          <div className={c.barra}>
            <div className={c.campoBusqueda}>
              <label htmlFor="buscar-platillo" className={c.srSolo}>
                Buscar platillo
              </label>
              <input
                id="buscar-platillo"
                type="search"
                className={c.busqueda}
                placeholder="Buscar un platillo por nombre"
                value={busqueda}
                onChange={(ev) => setBusqueda(ev.target.value)}
                autoComplete="off"
              />
            </div>
            <Boton compacto onClick={agregar}>
              Agregar platillo
            </Boton>
          </div>

          <div ref={refVistas} className={c.vistas} role="group" aria-label="Qué platillos ver">
            <Chip activo={vista === 'activos'} onClick={() => setVista('activos')}>
              Activos ({activos.length})
            </Chip>
            <Chip activo={vista === 'bajas'} onClick={() => setVista('bajas')}>
              Dados de baja ({bajas.length})
            </Chip>
          </div>

          {menu.truncado && (
            <p className={c.ayudaLista} role="status">
              Mostrando los primeros {TOPES_MENU.pagina * TOPES_MENU.paginasMaximas} platillos de cada lista; usa la búsqueda para encontrar el resto.
            </p>
          )}

          {avisos}

          <PorRevisar
            platillos={enOrden}
            sinQuedar={menu.sinQuedar}
            arriba={JSON.stringify(arriba)}
            oculta={q !== '' || vista !== 'activos'}
            alContestar={menu.contestarAlergeno}
            alMoverse={seMovieronTodas}
          />

          <p id="ayuda-reordenar" className={mostrarAyuda ? c.ayudaLista : c.srSolo}>
            Arrastra el asa de un platillo para cambiar su orden dentro de la categoría, o enfócala y usa las flechas ↑ ↓.
          </p>

          {grupos.length === 0 ? (
            <p className={c.sinResultados} role="status">
              {q
                ? `No encontramos «${busqueda.trim()}» en tu carta.`
                : vista === 'bajas'
                  ? 'No hay platillos dados de baja.'
                  : 'No hay platillos activos. Reactívalos desde «Dados de baja» o agrega uno nuevo.'}
            </p>
          ) : (
            grupos.map((g) => {
              const clave = g.categoriaId ?? CLAVE_SIN_CATEGORIA;
              return (
                <GrupoCategoria
                  key={clave}
                  categoriaId={g.categoriaId}
                  nombre={g.nombre}
                  filas={g.filas}
                  abierto={estaAbierto(g, q, cerradas)}
                  enCamino={menu.interruptores.enCamino}
                  notas={menu.interruptores.notas}
                  abriendo={abriendo}
                  // Con «Reintentar» ya se sabe cómo quedó: nada que decir en la fila.
                  noAbrio={menu.sinComprobar.has(noAbrio) ? noAbrio : null}
                  reordenable={vista === 'activos' && !q}
                  alAlternar={alternar}
                  alReordenar={reordenarGrupo(clave, g.categoriaId)}
                  acciones={acciones}
                />
              );
            })
          )}
        </div>
      )}

      {editando && (
        <EditorPlatillo
          key={editando.id ?? 'nuevo'}
          platillo={enEdicion}
          categorias={categorias}
          categoriaInicial={editando.categoria}
          alGuardar={(completo, abierto, puesto) => menu.guardar(editando.id, completo, abierto, puesto)}
          alSubirFoto={async (archivo, nombre) => {
            if (editando.id) await menu.subirFoto(editando.id, archivo, nombre);
          }}
          alQuitarFoto={async () => {
            if (editando.id) await menu.quitarFoto(editando.id);
          }}
          alCerrar={() => {
            // Un guardado que contesta tarde no cierra la hoja que se abrió después.
            setEditando((abierta) => (abierta === editando ? null : abierta));
            void menu.comprobar(editando.id);
          }}
        />
      )}
      {platilloABaja && (
        <HojaBaja
          nombre={platilloABaja.nombre}
          alCerrar={() => setABaja(null)}
          alConfirmar={() => {
            void poner(platilloABaja.id, 'activo', false);
            setABaja(null);
          }}
        />
      )}
    </>
  );
}

/** Pantalla Menú del panel (`/admin/menu`): el servicio real sobre `http.ts` y el restaurante activo. */
export default function PantallaMenu() {
  const { api } = useSesion();
  const { activo } = useRestauranteActivo();
  const servicio = useMemo(() => crearServicioMenu(api), [api]);
  const cuentas = useMemo(() => crearServicioResumen(api), [api]);
  if (!activo) return null;
  return (
    <LimiteMenu key={activo.id}>
      <PantallaMenuConServicio
        servicio={servicio}
        restaurante={activo}
        resumen={<TarjetaResumen servicio={cuentas} rid={activo.id} />}
      />
    </LimiteMenu>
  );
}
