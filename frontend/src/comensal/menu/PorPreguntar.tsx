import estilos from './Menu.module.css';

/**
 * AC-47.3: «Dice "sin queso": pregunta», una por alérgeno filtrado y sin marcar, igual en la tarjeta y en el platillo
 * abierto. `enElPie` es la del platillo abierto (dentro de `AvisosDelPie`): su zona existe aunque esté vacía, para que el
 * lector de pantalla anuncie lo que cambie.
 */
export function PorPreguntar({ id, frases, enElPie = false }: { id: string; frases: string[]; enElPie?: boolean }) {
  if (frases.length === 0 && !enElPie) return null;
  return (
    <div id={id} className={enElPie ? estilos.enElPie : estilos.porPreguntar} aria-live={enElPie ? 'polite' : undefined}>
      {frases.map((frase) => (
        <p key={frase}>{`Dice "${frase}": pregunta`}</p>
      ))}
    </div>
  );
}
