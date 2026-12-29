import estilos from './Textos.module.css';
import { useTextosPublicados } from './textosDelPanel';

const PAGINAS = [
  ['Aviso de privacidad', '/privacidad'],
  ['Términos del servicio', '/terminos#restaurantes'],
  ['Acerca de Carta', '/acerca'],
  ['Reclamar una foto', '/derechos-de-autor'],
] as const;

/** Al pie del panel (AC-49.4). En otra pestaña, para no perder lo que se estaba haciendo. Sin publicar, nada. */
export function EnlacesDelPanel() {
  if (useTextosPublicados() === null) return null;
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
