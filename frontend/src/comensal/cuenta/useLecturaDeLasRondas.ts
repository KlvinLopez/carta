import { useCallback, useEffect, useRef } from 'react';

/**
 * Con «Mi orden» abierta, un cambio de la mesa que no mueve las rondas vuelve a preguntar la cuenta como mucho una vez en
 * este plazo [supuesto]: con una lectura por cambio, una mesa que agrega mucho gasta el límite de peticiones de la persona
 * y sus propias acciones reciben 429 (T-4.131).
 */
export const ENTRE_LECTURAS_DE_LAS_RONDAS_MS = 5_000;

interface Turno {
  rondas: string | null;
  ultima: number;
  reloj?: ReturnType<typeof setTimeout>;
  /** Tocaba leer con la página oculta. */
  pendiente: boolean;
}
const nuevo = (): Turno => ({ rondas: null, ultima: 0, pendiente: false });

/**
 * Las lecturas de la cuenta mientras «Mi orden» enseña rondas (AC-12.7). `rondas` es `null` cuando no las enseña; si no, la
 * huella de las rondas: al aparecer o cambiar se lee al instante. Con cualquier otro estado nuevo de la mesa, como mucho una
 * por plazo y siempre una al final. Con la página oculta no sale ninguna: la que quedó pendiente sale al volver.
 */
export function useLecturaDeLasRondas(rondas: string | null, estado: unknown, leer: () => Promise<void>) {
  const turno = useRef(nuevo());
  const salir = useCallback(() => {
    const t = turno.current;
    clearTimeout(t.reloj);
    t.reloj = undefined;
    t.pendiente = document.visibilityState === 'hidden';
    if (t.pendiente) return;
    t.ultima = Date.now();
    void leer();
  }, [leer]);

  const activa = rondas !== null;
  useEffect(() => {
    if (!activa) return;
    const alVolver = () => {
      if (turno.current.pendiente) salir();
    };
    document.addEventListener('visibilitychange', alVolver);
    return () => {
      document.removeEventListener('visibilitychange', alVolver);
      clearTimeout(turno.current.reloj);
      turno.current = nuevo();
    };
  }, [activa, salir]);

  useEffect(() => {
    if (rondas === null) return;
    const t = turno.current;
    if (t.rondas !== rondas) {
      t.rondas = rondas;
      salir();
      return;
    }
    if (t.reloj !== undefined || t.pendiente) return;
    // El reloj del teléfono puede moverse: nunca se espera más de un plazo.
    const falta = Math.min(t.ultima + ENTRE_LECTURAS_DE_LAS_RONDAS_MS - Date.now(), ENTRE_LECTURAS_DE_LAS_RONDAS_MS);
    if (falta <= 0) salir();
    else t.reloj = setTimeout(salir, falta);
  }, [rondas, estado, salir]);
}

/**
 * La lectura adelantada (AC-12.7, T-4.131): una comanda que no se conocía se lee ya, con la hoja cerrada, para que al abrir
 * «Mi orden» sus renglones estén ahí y no empujen ningún botón. Sólo por comandas nuevas (por su id). Con otra lectura a
 * cargo (`otraLee`: la hoja de la orden o la de la cuenta) sólo se apuntan. Con la página oculta no sale, y si falla no se
 * insiste: se lee al abrir.
 */
export function useLecturaPorComandaNueva(quien: string | null, comandas: readonly { id: string }[] | undefined, otraLee: boolean, leer: () => Promise<void>) {
  const conocidas = useRef({ quien, ids: new Set<string>() });
  useEffect(() => {
    if (conocidas.current.quien !== quien) conocidas.current = { quien, ids: new Set() };
    const nuevas = (comandas ?? []).filter((c) => !conocidas.current.ids.has(c.id));
    if (nuevas.length === 0 || (!otraLee && document.visibilityState === 'hidden')) return;
    for (const c of nuevas) conocidas.current.ids.add(c.id);
    if (!otraLee) void leer();
  }, [quien, comandas, otraLee, leer]);
}
