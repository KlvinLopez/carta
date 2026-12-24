import type { Plugin } from 'vite';

export const DOMINIO_PANEL_LOCAL: string;
export function hostParaLaApi(host: string | undefined): string;
export function destinoEnElPanel(metodo: string | undefined, host: string | undefined, url: string | undefined): { redirigir?: string; reescribir?: string } | null;
export function panelEnDesarrollo(): Plugin;
