/** Los textos de la baja que dependen de un dato. Ninguno promete una fecha de borrado (AC-44.6). */

export const tituloDeMesas = (numeros: number[]) =>
  numeros.length === 1
    ? `Primero cierra la mesa ${numeros[0]}`
    : `Primero cierra las mesas ${numeros.slice(0, -1).join(', ')} y ${numeros[numeros.length - 1]}`;

export const queHacerConLasMesas = (numeros: number[]) =>
  `${numeros.length === 1 ? 'Libérala' : 'Libéralas'} en Pedidos y regresa aquí. No se ha dado de baja nada.`;

const UN_DIA = 86_400_000;

/**
 * «hoy a las 17:30» o «mañana a las 19:00», en la hora del restaurante (AC-44.11). `null` si el error no trae una hora
 * que se entienda o no cae en esos dos días: no se inventa ninguna.
 */
export function cuandoPodra(puedeDesde: unknown, zona: string | undefined, ahora = new Date()): string | null {
  if (typeof puedeDesde !== 'string' || !zona) return null;
  const desde = new Date(puedeDesde);
  if (Number.isNaN(desde.getTime())) return null;
  try {
    const formato = new Intl.DateTimeFormat('en-CA', {
      timeZone: zona,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    const enZona = (fecha: Date) => {
      const p = Object.fromEntries(formato.formatToParts(fecha).map((x) => [x.type, x.value]));
      return { dia: Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)), hora: Number(p.hour), minuto: p.minute };
    };
    // Al minuto siguiente: a las 18:59:30 todavía no se puede decir «a las 18:59».
    const cuando = enZona(new Date(Math.ceil(desde.getTime() / 60_000) * 60_000));
    const dias = (cuando.dia - enZona(ahora).dia) / UN_DIA;
    if (dias !== 0 && dias !== 1) return null;
    return `${dias === 0 ? 'hoy' : 'mañana'} a ${cuando.hora === 1 ? 'la' : 'las'} ${cuando.hora}:${cuando.minuto}`;
  } catch {
    return null;
  }
}

export const reabiertoHacePoco = (cuando: string | null) =>
  cuando
    ? `La volviste a abrir hace poco. Podrás darla de baja ${cuando}.`
    : 'La volviste a abrir hace poco. Todavía no puedes darla de baja; inténtalo más tarde.';
