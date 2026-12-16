import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import estilos from './Confeti.module.css';
import { prefiereMenosMovimiento } from './movimiento';

const PIEZAS = 30; // ≤ 34 (regla 15); 6 colores × 5 salidas = 30 combinaciones distintas, sin azar
const DURACION_MS = 1700;

/**
 * Confeti de CSS, una sola vez. Va en un portal (es `position: fixed`, regla 12), no recibe toques ni lo lee un
 * lector de pantalla, y con `prefers-reduced-motion: reduce` ni siquiera se monta (regla 21). Sólo comensal.
 */
export function Confeti({ alTerminar }: { alTerminar: () => void }) {
  const [activo] = useState(() => !prefiereMenosMovimiento());
  const fin = useRef(alTerminar);
  fin.current = alTerminar;
  useEffect(() => {
    const t = window.setTimeout(() => fin.current(), activo ? DURACION_MS + 200 : 0);
    return () => window.clearTimeout(t);
  }, [activo]);
  if (!activo) return null;
  return createPortal(
    <div className={estilos.confeti} aria-hidden="true" data-testid="confeti">
      {Array.from({ length: PIEZAS }, (_, i) => (
        <span key={i} className={estilos.pieza} data-c={i % 6} data-x={i % 5} />
      ))}
    </div>,
    document.body,
  );
}

/**
 * Celebra un hito nuevo: la clave que no estaba cuando la pantalla se hizo con datos. Lo que ya estaba (una recarga, una
 * ronda ya servida) no celebra; cada clave celebra una vez.
 */
export function Celebracion({ claves, lista }: { claves: string[]; lista: boolean }) {
  const vistas = useRef<Set<string> | null>(null);
  const [celebrando, setCelebrando] = useState(false);
  const [nuevas, setNuevas] = useState(0);
  const huella = claves.join('|');
  useEffect(() => {
    if (!lista) return;
    if (vistas.current === null) {
      vistas.current = new Set(claves);
      return;
    }
    const sinVer = claves.filter((c) => !vistas.current!.has(c));
    if (sinVer.length === 0) return;
    sinVer.forEach((c) => vistas.current!.add(c));
    setCelebrando(true);
    setNuevas((n) => n + 1);
  }, [huella, lista]);
  return celebrando ? <Confeti key={nuevas} alTerminar={() => setCelebrando(false)} /> : null;
}
