import { useState } from 'react';
import { useLocation, useNavigationType, useParams } from 'react-router-dom';

import { espejoLocal } from './entrada/espejo';
import { PantallaError } from './entrada/PantallaError';
import { esEntrarRespuesta, type EntrarRespuesta } from './entrada/servicio';
import type { PaseInicial } from './entrada/useEntrada';
import { PantallaLlave } from './llave/PantallaLlave';
import { SesionMesa } from './SesionMesa';

/** Forma de `mesa.codigo_publico` (03 §2: ≥ 22 caracteres, columna de 100). */
export const CODIGO_MESA = /^[A-Za-z0-9_-]{22,100}$/;

/** Lo que `navigate('/m/mesa', { state })` lleva: una entrada recién hecha (`/m/llave`) o el restaurante de «Seguir en la mesa N». */
interface EstadoDePase {
  entrada?: unknown;
  noSubieron?: string[];
  restaurante?: { nombre: string; slug: string } | null;
}

const esTextos = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** Lo último que este teléfono supo de su mesa es esa misma entrada: la misma sesión y la misma persona. */
function esLaGuardada(entrada: EntrarRespuesta): boolean {
  const huella = espejoLocal.leer();
  return huella !== null && huella.sesion === entrada.sesion.id && huella.miembro === entrada.miembro.id;
}

/**
 * `/m/mesa`: vuelve a su mesa con el pase, sin código de mesa ni llave (A5); un estado de la navegación mal formado se ignora.
 *
 * El navegador guarda la entrada con la página, así que al recargar, al volver atrás o al duplicar la pestaña (`POP`) puede ser
 * de otro día y de otro restaurante. **El historial no prueba nada** (T-4.145): ahí sólo vale si es la que el teléfono tiene
 * guardada, que es lo que deja recargar sin red; si no, se le pregunta al servidor antes de pintar una mesa.
 */
function AreaMesa() {
  const { state } = useLocation() as { state: EstadoDePase | null };
  const navegacion = useNavigationType();
  const [inicio] = useState(() => {
    const e = state && typeof state === 'object' ? state : {};
    const entrada = esEntrarRespuesta(e.entrada) ? e.entrada : undefined;
    const ajeno = e.entrada !== undefined && navegacion === 'POP' && !(entrada && esLaGuardada(entrada));
    const pase: PaseInicial = { entrada: ajeno ? undefined : entrada, restaurante: e.restaurante ?? null };
    return { ajeno, pase, noSubieron: !ajeno && esTextos(e.noSubieron) ? e.noSubieron : [] };
  });
  return <SesionMesa codigo={null} pase={inicio.pase} noSubieron={inicio.noSubieron} historialAjeno={inicio.ajeno} />;
}

/**
 * Área del comensal (`/m/:codigo/*`): escanear el QR enseña el menú (AC-42.1) y a la mesa se une con una llave. `/m/llave` es
 * el destino del QR de una llave y `/m/mesa` vuelve a la mesa con el pase; ninguna de las dos es un código de mesa (los
 * códigos miden ≥ 22 caracteres).
 */
export default function AreaComensal() {
  const { codigo } = useParams<{ codigo: string }>();
  if (codigo === 'llave') return <PantallaLlave />;
  if (codigo === 'mesa') return <AreaMesa />;

  // Un código que no puede ser de una mesa no llega a la API: la misma pantalla que un 404.
  if (!codigo || !CODIGO_MESA.test(codigo)) {
    return <PantallaError clase="mesa_invalida" onReintentar={() => undefined} />;
  }
  return <SesionMesa key={codigo} codigo={codigo} />;
}
