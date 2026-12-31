import estilos from './Barra.module.css';

/** Lo que dice un botón de la barra: a la izquierda qué es, a la derecha el importe o el paso. Juntos son su nombre. */
export function TextoDeBarra({ que, cuanto }: { que: string; cuanto?: string }) {
  return (
    <>
      <span>{que}</span>{' '}
      {cuanto ? (
        <>
          <span className={estilos.soloLectores}>·</span>{' '}
        </>
      ) : null}
      <span>
        {cuanto}
        <span aria-hidden="true"> →</span>
      </span>
    </>
  );
}
