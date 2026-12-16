import estilos from './Palomita.module.css';

/** Palomita de éxito: el trazo se dibuja en 300 ms (`stroke-dashoffset`; `animada={false}` la pinta ya hecha). Decorativa: el texto de al lado dice lo que pasó. */
export function Palomita({ className, animada = true }: { className?: string; animada?: boolean }) {
  return (
    <svg className={`${estilos.palomita} ${className ?? ''}`} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path className={animada ? estilos.trazo : undefined} d="M5 12.5 9.8 17 19 7.5" pathLength={1} />
    </svg>
  );
}
