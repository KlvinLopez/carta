import type { BloqueTexto } from '../../compartido/textos/TextoLegal';
import { TextoLegal } from '../../compartido/textos/TextoLegal';
import type { Analitica } from '../analitica/cola';
import { InterruptorConteo } from './InterruptorConteo';
import estilos from './Textos.module.css';

/** El aviso corto entero y, bajo él, cómo decir que no al conteo (AC-49.8). */
export function AvisoCorto({ bloques, enRevision, analitica, nivel = 3 }: { bloques: BloqueTexto[]; enRevision: boolean; analitica: Analitica; nivel?: 2 | 3 }) {
  return (
    <section aria-label="Aviso de privacidad" className={estilos.aviso}>
      {enRevision && <p className={estilos.enRevision}>Texto en revisión: todavía no vale</p>}
      <TextoLegal bloques={bloques} nivel={nivel} />
      <InterruptorConteo analitica={analitica} nivel={nivel} />
    </section>
  );
}
