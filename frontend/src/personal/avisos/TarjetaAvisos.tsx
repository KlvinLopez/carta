// La tarjeta «Activar avisos» de Mesas (T-4.71). Va donde el prototipo pone la alerta del mesero: después de lo urgente y
// antes de la rejilla de mesas (`prototipo/js/mesero.jsx`, `MisMesas`; `capitan.jsx`, `CapInicio`).
import { useEffect, useRef, useState } from 'react';

import { CAMBIALO_EN_LOS_AJUSTES, renglonesDeBateria } from '../../avisos/textos';
import { Boton, Tarjeta } from '../../compartido/componentes';
import { useSinMoverLoDeAbajo } from '../../compartido/useSinMoverLoDeAbajo';
import estilos from './TarjetaAvisos.module.css';
import { QUITADOS, type AvisosDelPersonal } from './useAvisosDelAparato';

export const QUE_VA_A_PASAR =
  'Si una comanda lleva 10 minutos sin que nadie la atienda, Carta le manda un aviso a este aparato, aunque tengas la app cerrada. Al tocar «Salir» deja de avisar hasta que alguien entre con su PIN.';

interface Props {
  avisos: AvisosDelPersonal;
  /** Volver a la entrada con PIN, diciendo por qué. */
  onPedirPin: () => void;
}

export function TarjetaAvisos({ avisos, onPedirPin }: Props) {
  const { estado, haciendo, nota, activar, probar, quitar } = avisos;
  // Dónde cambiar la batería se lee una vez, y Mesas se mira toda la noche (T-4.126): abierto recién activado; al salir de
  // Mesas la tarjeta se desmonta y vuelve recogido bajo su botón.
  const [abierta, setAbierta] = useState(false);
  const bateria = renglonesDeBateria();
  // El botón «Quitar» desaparece al quitar: el foco va a lo que dice que quedó, no al principio de la página.
  const dicho = useRef<HTMLParagraphElement>(null);
  const notaDeAntes = useRef(nota);
  useEffect(() => {
    if (nota === QUITADOS && notaDeAntes.current !== nota) dicho.current?.focus();
    notaDeAntes.current = nota;
  }, [nota]);
  // Llega después que las mesas y cambia de botones donde estaban otros: el toque que iba a una mesa abriría la pregunta del
  // navegador, y quien contesta que no ya no la vuelve a ver.
  const caja = useRef<HTMLDivElement>(null);
  const callada = estado.a === 'cargando' || estado.a === 'oculta';
  useSinMoverLoDeAbajo(caja, callada ? '' : `${estado.a}|${nota ?? ''}`);
  if (callada) return <div ref={caja} className={estilos.callada} />;
  return (
    <div ref={caja}>
      <Tarjeta tono="crema-baja" className={estilos.tarjeta} aria-label="Avisos en este aparato">
        {estado.a === 'apagada' && (
          <>
            <p className={estilos.texto}>{QUE_VA_A_PASAR}</p>
            <div className={estilos.acciones}>
              <Boton
                compacto
                cargando={haciendo === 'activar'}
                onClick={() => {
                  setAbierta(true);
                  activar();
                }}
              >
                Activar avisos
              </Boton>
            </div>
          </>
        )}
        {estado.a === 'recibe' && (
          <>
            <p className={estilos.titulo}>Este aparato te avisa</p>
            <div className={estilos.acciones}>
              <Boton compacto variante="secundario" cargando={haciendo === 'prueba'} onClick={probar}>
                Mandar una de prueba
              </Boton>
              <Boton compacto variante="fantasma" cargando={haciendo === 'quitar'} onClick={quitar}>
                Quitar
              </Boton>
              {bateria.length > 0 && (
                <Boton compacto variante="fantasma" aria-expanded={abierta} onClick={() => setAbierta((antes) => !antes)}>
                  ¿Tarda en avisar?
                </Boton>
              )}
            </div>
          </>
        )}
        {estado.a === 'bloqueada' && (
          <>
            <p className={estilos.titulo}>Este aparato no te va a avisar</p>
            <p className={estilos.texto}>Las notificaciones están bloqueadas. {CAMBIALO_EN_LOS_AJUSTES}</p>
          </>
        )}
        {estado.a === 'sin_soporte' && <p className={estilos.texto}>Este navegador no puede avisarte con Carta cerrada. Déjala abierta para ver las mesas.</p>}
        {estado.a === 'instalar' && (
          <>
            <p className={estilos.texto}>En iPhone y iPad, los avisos sólo llegan si Carta está en la pantalla de inicio.</p>
            <details className={estilos.como}>
              <summary>Cómo ponerla</summary>
              <ol className={estilos.pasos}>
                <li>Toca «Compartir».</li>
                <li>Toca «Agregar a Inicio».</li>
                <li>Toca «Agregar».</li>
                <li>Abre el ícono nuevo, «Personal». El dueño autoriza este aparato otra vez, y ahí activas los avisos. Si tenías un ícono de antes, lo puedes quitar.</li>
              </ol>
            </details>
          </>
        )}
        {estado.a === 'pide_pin' && (
          <>
            <p className={estilos.texto}>Para activar los avisos, escribe tu PIN otra vez.</p>
            <div className={estilos.acciones}>
              <Boton compacto onClick={onPedirPin}>
                Escribir mi PIN
              </Boton>
            </div>
          </>
        )}
        {estado.a === 'suspendidos' && (
          <>
            <p className={estilos.texto}>Por ahora Carta no manda avisos al teléfono.</p>
            <div className={estilos.acciones}>
              <Boton compacto variante="fantasma" cargando={haciendo === 'quitar'} onClick={quitar}>
                Quitar
              </Boton>
            </div>
          </>
        )}
        <p ref={dicho} tabIndex={-1} className={estilos.nota} role="status">
          {nota}
        </p>
        {/* Después de la nota: lo que contesta «Mandar una de prueba» se queda junto a su botón. */}
        {estado.a === 'recibe' &&
          abierta &&
          bateria.map((renglon) => (
            <p key={renglon} className={estilos.texto}>
              {renglon}
            </p>
          ))}
      </Tarjeta>
    </div>
  );
}
