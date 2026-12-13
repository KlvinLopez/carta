/** Una fecha inválida no debe costar la pantalla (`Intl` lanza `RangeError`): se pinta «—». */
export const SIN_FECHA = '—';
const valida = (iso: string) => !Number.isNaN(Date.parse(iso));
const MIN = 60_000;
const HORA = 60 * MIN;
const DIA = 24 * HORA;

const formato = (opciones: Intl.DateTimeFormatOptions, zona?: string) =>
  new Intl.DateTimeFormat('es-MX', zona ? { ...opciones, timeZone: zona } : opciones);

/** «hace 3 min», «hace 2 h», «hace 4 días»; una hora futura (reloj desajustado) se lee como «ahora». */
export function haceCuanto(iso: string, ahora: number): string {
  const dif = ahora - Date.parse(iso);
  if (Number.isNaN(dif)) return SIN_FECHA;
  if (!(dif >= MIN)) return 'hace un momento';
  if (dif < HORA) return `hace ${Math.floor(dif / MIN)} min`;
  if (dif < DIA) return `hace ${Math.floor(dif / HORA)} h`;
  const dias = Math.floor(dif / DIA);
  return dias === 1 ? 'hace 1 día' : `hace ${dias} días`;
}

/** `zona` sólo la fijan las pruebas; en el panel se usa la del navegador del dueño. */
export const fechaDe = (iso: string, zona?: string): string =>
  valida(iso) ? formato({ day: 'numeric', month: 'long' }, zona).format(new Date(iso)) : SIN_FECHA;

/** `vence_en` lo calcula el servidor; aquí sólo se escribe: «el viernes 18 de diciembre, 12:00 p.m.». */
export const venceDe = (iso: string, zona?: string): string =>
  valida(iso)
    ? `${formato({ weekday: 'long', day: 'numeric', month: 'long' }, zona).format(new Date(iso))}, ${formato({ hour: 'numeric', minute: '2-digit' }, zona).format(new Date(iso))}`
    : SIN_FECHA;
