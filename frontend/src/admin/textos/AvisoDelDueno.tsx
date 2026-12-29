import { TextoLegal } from '../../compartido/textos/TextoLegal';
import estilos from './Textos.module.css';
import type { TextosDelDueno } from './textosDelPanel';

export const EN_REVISION = 'Texto en revisión: todavía no vale.';

/** El aviso corto del dueño, abierto (AC-49.16). Va debajo de los botones: al llegar no los mueve. */
export function AvisoDelDueno({ textos }: { textos: TextosDelDueno }) {
  return (
    <section className={estilos.aviso} aria-label="Aviso de privacidad">
      {textos.enRevision && <p className={estilos.enRevision}>{EN_REVISION}</p>}
      <TextoLegal bloques={textos.aviso} nivel={2} />
    </section>
  );
}
