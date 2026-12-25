export declare const MESAS_DE_LA_SEMILLA: number;
export declare const POR_MESA: number;
export declare const MESEROS: string[];
export declare const CAPITANA: string;

export interface Comensal {
  id: string;
  mesa: number;
  nombre: string;
  ronda1: number[];
  ronda2: number[];
  propina: { tipo: 'boton'; texto: string } | { tipo: 'otra'; pesos: number };
  aviso: boolean;
}

export interface Plan {
  semilla: number;
  mesas: number[];
  llena: number;
  mesaRepetida: number;
  porCompanero: number;
  validaLaCapitana: number;
  comensales: Comensal[];
  tropiezos: {
    codigoVencido: string;
    mesaLlena: string;
    recarga: string;
    sesionBorrada: string;
    dobleToque: string;
    sinRed: string;
    agotado: { platillo: number; quienes: string[]; reemplazos: number[] };
  };
  cuenta: { deja: string; toma: string };
}

export declare function azar(semilla: number): () => number;
export declare function negarDireccion(texto: string): string;
export declare function leerArgumentos(argumentos: string[]): { semilla: number | null; salida: string | null };
export declare function planear(semilla: number, platillos: number): Plan;
export declare function huella(acciones: string[]): string;
