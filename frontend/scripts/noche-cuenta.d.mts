export declare function compararPlatillos(datos: { confirmados: Map<string, number>; enComandas: Map<string, number>; esperadas: number }): {
  distintos: { clave: string; telefono: number; comandas: number }[];
  piezas: number;
  bien: boolean;
};
export declare function compararCobros(datos: { vistos: Map<string, number>; cobrados: Map<string, number>; cuentas: number }): {
  distintos: { persona: string; visto: number | null; cobrado: number | null }[];
  bien: boolean;
};
export declare function aparatosYPinesEnClaro(texto: string, codigosDeAparato: string[]): string[];
