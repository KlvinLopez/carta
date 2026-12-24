export interface ResumenDePasos {
  corridos: number;
  saltados: number;
  motor: string;
  esperados: number;
  saltos?: string[];
}

export declare function lineaDePasos(resumen: Omit<ResumenDePasos, 'saltos'>): string;
export declare function resumenDePasos(texto: string): ResumenDePasos | null;
export declare function faltaDePasos(resumen: ResumenDePasos | null): string | null;
