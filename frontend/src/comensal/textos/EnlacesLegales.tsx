import estilos from './Textos.module.css';
import { useEstadoTextos } from './textosDelComensal';

const PAGINAS = [
  ['Aviso de privacidad', '/privacidad'],
  ['Condiciones', '/terminos#comensal'],
  ['Acerca de Carta', '/acerca'],
  ['Reclamar una foto', '/derechos-de-autor'],
] as const;

/** Al pie del menú y en la portada (AC-49.4). En otra pestaña, para no perder lo armado. Sin publicar, nada. */
export function EnlacesLegales() {
  if (useEstadoTextos().publicados === null) return null;
  return (
    <nav aria-label="Textos legales" className={estilos.enlaces}>
      {PAGINAS.map(([nombre, pagina]) => (
        <a key={pagina} className={estilos.enlace} href={pagina} target="_blank" rel="noopener noreferrer">
          {nombre}
        </a>
      ))}
    </nav>
  );
}
