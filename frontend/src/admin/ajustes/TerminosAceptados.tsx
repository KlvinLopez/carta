import type { Restaurante } from '../armazon/RestauranteActivo';
import c from '../gestion/Gestion.module.css';

/** El día en que se aceptó, en la hora del restaurante, como en la lista de `scripts/aceptaciones.py`. */
function diaDe(iso: string, zona: string | undefined): string | null {
  try {
    return new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'long', year: 'numeric', timeZone: zona }).format(new Date(iso));
  } catch {
    return null; // una fecha o una zona que este navegador no entiende no cuesta la pantalla
  }
}

/**
 * Qué versión de los términos aceptó uno de sus dueños y cuándo (T-4.117). El servidor sólo lo manda al propietario y con
 * los textos publicados: sin eso no se pinta nada. Se acepta en la franja, el único sitio con ese botón.
 */
export function TerminosAceptados({ restaurante }: { restaurante: Restaurante }) {
  const { terminos, horario } = restaurante;
  if (!terminos) return null;
  const { aceptada, falta } = terminos;
  const dia = aceptada && diaDe(aceptada.aceptada_en, horario?.zona_horaria);
  return (
    <section className={c.seccion} aria-labelledby="titulo-terminos">
      <h2 id="titulo-terminos" className={c.subtitulo}>
        Términos del servicio
      </h2>
      {aceptada && (
        <p className={c.ayuda}>
          Aceptados: la versión {aceptada.version}
          {dia && `, el ${dia}`}.
        </p>
      )}
      {falta && <p className={c.ayuda}>{aceptada ? 'Hay unos nuevos por aceptar.' : 'Faltan por aceptar.'}</p>}
    </section>
  );
}
