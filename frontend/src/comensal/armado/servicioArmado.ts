import { ErrorApi } from '../../compartido/http';
import type { ItemArmado } from '../entrada/servicio';
import type { MenuPublico } from '../menu/servicioMenu';
import type { AlmacenOrden } from '../orden/almacenOrden';
import { notaALaVista, sobranEnLaNota, type NotasEscritas, notaParaEnviar } from '../orden/nota';
import type { ItemDeOrden, MiOrden, ServicioOrden } from '../orden/servicioOrden';

/** El mismo tope por platillo que `esMiOrden` y el servidor (`MAX_CANTIDAD_ARMADA`). */
const MAX_CANTIDAD = 99;

const centavos = (pesos: number) => Math.round(pesos * 100);
const noExiste = () => new ErrorApi(404, 'PLATILLO_NO_DISPONIBLE', 'Ese platillo ya no está disponible hoy.');
const noAplica = () => new ErrorApi(404, 'RUTA_NO_ENCONTRADA', 'Eso sólo se hace dentro de la mesa.');

function conTotales(items: ItemDeOrden[]): MiOrden {
  const filas = items.map((i) => ({ ...i, subtotal: (centavos(i.precio_unitario) * i.cantidad) / 100 }));
  return { id: 'armado', estado: 'armando', items: filas, subtotal: filas.reduce((t, i) => t + centavos(i.subtotal), 0) / 100 };
}

/**
 * La orden **antes de unirse** (AC-42.1), con la forma de `ServicioOrden` para que `useOrden`, la barra y la hoja de siempre
 * la muestren: se arma en el teléfono con el nombre y el precio que dice el menú (sólo para mostrarlos: al unirse sube
 * `platillo_id`, cantidad y nota, y el precio lo lee el servidor, regla dura 4). Nada sale a la red.
 */
export function crearServicioArmado({ slug, menu, almacen }: { slug: string; menu: () => MenuPublico | null; almacen: AlmacenOrden }): ServicioOrden {
  let actual: MiOrden | null = null;
  let n = 0;
  const items = (): ItemDeOrden[] => (actual ??= almacen.leer(slug))?.items.map((i) => ({ ...i })) ?? [];
  const platillo = (id: string) => {
    for (const c of menu()?.categorias ?? []) {
      const p = c.platillos.find((x) => x.id === id);
      if (p) return p;
    }
    return null;
  };
  const dejar = (lista: ItemDeOrden[]): MiOrden => (actual = conTotales(lista));
  const idNuevo = () => `armado-${Date.now().toString(36)}-${(n += 1)}`;
  return {
    async agregar(platilloId, cantidad, notas) {
      const p = platillo(platilloId);
      if (!p || !p.disponible) throw noExiste();
      const nota = notas?.trim() || null;
      const lista = items();
      const mismo = lista.find((i) => i.platillo_id === platilloId && (i.notas ?? null) === nota);
      if (mismo) mismo.cantidad = Math.min(MAX_CANTIDAD, mismo.cantidad + cantidad);
      else lista.push({ id: idNuevo(), platillo_id: platilloId, nombre: p.nombre, cantidad: Math.min(MAX_CANTIDAD, cantidad), notas: nota, precio_unitario: Number(p.precio), subtotal: 0 });
      return dejar(lista);
    },
    async cambiar(itemId, cambios) {
      const lista = items();
      const i = lista.find((x) => x.id === itemId);
      if (!i) throw noExiste();
      if (cambios.cantidad !== undefined) i.cantidad = Math.max(1, Math.min(MAX_CANTIDAD, cambios.cantidad));
      if (cambios.notas !== undefined) i.notas = cambios.notas?.trim() || null;
      return dejar(lista);
    },
    async quitar(itemId) {
      return dejar(items().filter((i) => i.id !== itemId));
    },
    async confirmar() {
      throw noAplica();
    },
    async deshacer() {
      throw noAplica();
    },
    async noVoyAPedir() {
      throw noAplica();
    },
    async llamarMesero() {
      throw noAplica();
    },
  };
}

/**
 * Lo armado como el servidor lo recibe al unirse: sólo platillo, cantidad y nota (lo escrito manda sobre lo guardado); el
 * precio lo lee la base. Lo que tiene una nota que no cabe no sube (`conNotaLarga` lo nombra): no se corta, y una de más de
 * mil letras haría rechazar la entrada entera.
 */
export function ordenParaSubir(orden: MiOrden | null, escritas: NotasEscritas = {}): ItemArmado[] {
  return (orden?.items ?? []).flatMap((i) => {
    const nota = notaParaEnviar(notaALaVista(i, escritas));
    if (sobranEnLaNota(nota) > 0) return [];
    return [nota ? { platillo_id: i.platillo_id, cantidad: i.cantidad, notas: nota } : { platillo_id: i.platillo_id, cantidad: i.cantidad }];
  });
}

/** Los nombres de lo que `ordenParaSubir` deja fuera por su nota. */
export function conNotaLarga(orden: MiOrden | null, escritas: NotasEscritas = {}): string[] {
  return (orden?.items ?? []).filter((i) => sobranEnLaNota(notaALaVista(i, escritas)) > 0).map((i) => i.nombre);
}
