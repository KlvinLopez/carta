import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { vi, type Mock } from 'vitest';

import { analiticaSimulada } from '../../mocks/analiticaSimulada';
import { crearMenuSemilla, crearServicioMenuSimulado, type OpcionesMenuSimulado } from '../../mocks/servicioMenuComensalSimulado';
import type { Analitica, TipoEvento } from '../analitica/cola';
import { FILTROS_VACIOS, type AlmacenFiltros, type Filtros } from './filtros';
import { Menu, type PropsMenu } from './Menu';
import type { MenuPublico } from './servicioMenu';

export function analiticaFalsa(): { analitica: Analitica; registrar: Mock<(tipo: TipoEvento, platilloId?: string) => void> } {
  const registrar = vi.fn<(tipo: TipoEvento, platilloId?: string) => void>();
  const analitica: Analitica = { ...analiticaSimulada(), registrar, situar: vi.fn(), vaciar: vi.fn(), detener: vi.fn(), contar: vi.fn() };
  return { analitica, registrar };
}

export function almacenEnMemoria(inicial: Filtros = FILTROS_VACIOS): { almacen: AlmacenFiltros; guardar: Mock<(f: Filtros) => void>; actual: () => Filtros } {
  let actual = inicial;
  const guardar = vi.fn((f: Filtros) => {
    actual = f;
  });
  const almacen: AlmacenFiltros = { leer: () => actual, guardar };
  return { almacen, guardar, actual: () => actual };
}

/** Monta el menú con el servicio simulado, analítica falsa y filtros en memoria. */
export function montarMenu(opciones: OpcionesMenuSimulado & { filtros?: Filtros; props?: Partial<PropsMenu> } = {}) {
  const { filtros, props, ...resto } = opciones;
  const sim = crearServicioMenuSimulado(resto);
  const cola = analiticaFalsa();
  const mem = almacenEnMemoria(filtros);
  const u = userEvent.setup();
  const vista = render(
    <Menu slug="la-ceiba" mesa={7} servicio={sim.servicio} analitica={cola.analitica} almacen={mem.almacen} onVolver={() => undefined} {...props} />,
  );
  return { sim, cola, mem, u, ...vista };
}

/** Los nombres de los platillos de la lista por categorías (sin el Top 3 ni los títulos de la hoja). */
export function nombresEnLista(): string[] {
  return [...document.querySelectorAll('section[id^="categoria-"] h3')].map((h) => h.textContent ?? '');
}

const claves = (tupla: string) => [...tupla.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);

/** «La Ceiba» de `scripts/seed.py`, leída del archivo: el menú simulado lleva otros platillos y otros alérgenos. */
export function cartaDeLaSemilla(): MenuPublico {
  // vitest corre con `frontend/` como directorio de trabajo (npm --prefix frontend).
  const fuente = readFileSync(resolve(process.cwd(), '../scripts/seed.py'), 'utf8');
  const base = crearMenuSemilla();
  const modelo = base.categorias[0]!.platillos[0]!;
  const categorias = new Map<string, MenuPublico['categorias'][number]>();
  fuente.split('PlatilloSemilla(').slice(1).forEach((bloque, i) => {
    const campos = /^\s*"([^"]+)",\s*"([^"]+)",\s*"([^"]+)",\s*(\d+),\s*\(([^)]*)\),\s*\(([^)]*)\)/.exec(bloque);
    if (!campos) throw new Error(`No se pudo leer un platillo de scripts/seed.py: ${bloque.slice(0, 80)}`);
    const [, categoria, nombre, descripcion, precio, alergenos, etiquetas] = campos as unknown as string[];
    const actual = categorias.get(categoria!) ?? { ...base.categorias[0]!, id: `categoria-${categorias.size}`, nombre: categoria!, platillos: [] };
    actual.platillos.push({
      ...modelo,
      id: `semilla-${i}`,
      nombre: nombre!,
      descripcion: descripcion!,
      que_lleva: /^\s*que_lleva="([^"]+)"/m.exec(bloque)?.[1] ?? null,
      precio: Number(precio),
      alergenos: claves(alergenos!),
      etiquetas: claves(etiquetas!),
      disponible: !/^\s*disponible=False/m.test(bloque),
    });
    categorias.set(categoria!, actual);
  });
  const total = [...categorias.values()].reduce((n, c) => n + c.platillos.length, 0);
  if (total !== 22) throw new Error(`scripts/seed.py tenía 22 platillos y se leyeron ${total}`);
  return { ...base, categorias: [...categorias.values()], destacados: [] };
}
