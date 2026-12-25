export declare function compararPlatillos(datos: { confirmados: Map<string, number>; enComandas: Map<string, number>; esperadas: number }): {
  distintos: { clave: string; telefono: number; comandas: number }[];
  piezas: number;
  bien: boolean;
};
export declare function compararCobros(datos: { antes: Map<string, number>; vistos: Map<string, number>; cobrados: Map<string, number>; cuentas: number }): {
  distintos: { persona: string; antes: number | null; visto: number | null; cobrado: number | null }[];
  bien: boolean;
};
export declare function compararConsumo(datos: { mesas: { mesa: number; enComandas: number; cobrado: number }[]; cuantas: number }): {
  descuadres: { mesa: number; enComandas: number; cobrado: number; falta: number }[];
  bien: boolean;
};
export declare function propinaDelPlan(propina: { tipo: string; texto?: string; pesos?: number }, consumoCentavos: number): number;
export declare function compararPropinas(datos: { elegidas: Map<string, number>; cobradas: Map<string, number>; cuentas: number }): {
  distintos: { persona: string; elegida: number | null; cobrada: number | null }[];
  bien: boolean;
};
export interface GrupoDeComanda {
  alias: string;
  platillos: Record<string, number>;
}
export declare function leerComanda(grupos: { alias: string; lineas: string[] }[]): GrupoDeComanda[];
export declare function compararComanda(datos: { vista: GrupoDeComanda[]; esperada: GrupoDeComanda[] }): { faltan: string[]; sobran: string[]; bien: boolean };
export declare function compararVistas(datos: {
  lecturas: { quien: string; sesion: string; mesa: number; yo: string; miembros: string[]; comandas: string[] }[];
  miembros: Map<string, string>;
  comandas: Map<string, string>;
  telefonos: Map<string, { numero: number; propios: string[]; companeros: string[] }>;
}): { ajenas: { quien: string; fallos: string[]; veces: number }[]; sinComprobar: string[]; bien: boolean };
export declare function aparatosYPinesEnClaro(texto: string, codigosDeAparato: string[]): string[];
