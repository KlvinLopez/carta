export declare function rutaDe(url: string): string;
export declare const TAPAR: string[];
export declare function erroresDelRegistro(texto: string): string[];
export declare const CONOCIDOS: { regla: string; pantalla: string; hasta: number; motivo: string }[];

export interface Declaracion {
  quien: string;
  ruta: string;
  motivo: string;
  tipo?: 'http' | 'red' | 'consola' | 'pagina';
  metodo?: string;
  estado?: number;
  veces?: number | [number, number];
  pasos?: string[];
}

export declare function crearVigia(opciones: { carpetaDeCapturas: string; decir: (...partes: string[]) => void }): {
  vigilar(pagina: unknown, quien: string): void;
  capturar(pagina: unknown, motivo: string): string;
  paso(nombre: string): void;
  pasoActual(): string;
  esperar(declaracion: Declaracion): unknown;
  revisar(): Promise<{ sobran: string[]; faltan: string[]; vistos: string[]; deServidor: number; capturas: string[] }>;
  decir: (...partes: string[]) => void;
};
