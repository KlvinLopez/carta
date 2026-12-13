const MIN = 60_000;
const HORA = 60 * MIN;
const DIA = 24 * HORA;

const fechaCorta = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'long' });
const fechaConDia = new Intl.DateTimeFormat('es-MX', { weekday: 'long', day: 'numeric', month: 'long' });
const hora = new Intl.DateTimeFormat('es-MX', { hour: 'numeric', minute: '2-digit' });

/** «hace 3 min», «hace 2 h», «hace 4 días»; una hora futura (reloj desajustado) se lee como «ahora». */
export function haceCuanto(iso: string, ahora: number): string {
  const dif = ahora - Date.parse(iso);
  if (!(dif >= MIN)) return 'hace un momento';
  if (dif < HORA) return `hace ${Math.floor(dif / MIN)} min`;
  if (dif < DIA) return `hace ${Math.floor(dif / HORA)} h`;
  const dias = Math.floor(dif / DIA);
  return dias === 1 ? 'hace 1 día' : `hace ${dias} días`;
}

export const fechaDe = (iso: string): string => fechaCorta.format(new Date(iso));

/** `vence_en` lo calcula el servidor; aquí sólo se escribe: «el viernes 18 de diciembre, 12:00 p.m.». */
export const venceDe = (iso: string): string => `${fechaConDia.format(new Date(iso))}, ${hora.format(new Date(iso))}`;
