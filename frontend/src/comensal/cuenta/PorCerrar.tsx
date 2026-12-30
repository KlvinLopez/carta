import { useRef, useState, type MutableRefObject } from 'react';

import { Boton } from '../../compartido/componentes';
import { textoFueraDelMenu } from '../orden/textos';
import { Consumo } from './Consumo';
import estilos from './Cuenta.module.css';
import { MENSAJES } from './mensajes';
import { calcularPropina, eleccionInicial, type AlmacenPropina, type EleccionPropina } from './propina';
import { SelectorPropina } from './SelectorPropina';
import type { CuentaComensal } from './servicioCuenta';
import { Totales } from './Totales';
import type { ControladorCuenta, ResultadoCuenta } from './useCuenta';

/** Lo que la cuenta necesita de «Mi orden» para «Confirmarlos y cerrar mi cuenta». */
export interface OrdenParaCerrar {
  /** Guarda las notas escritas (AC-10.6). `false` si no se puede cerrar todavía. */
  antesDeConfirmar: () => Promise<boolean>;
  /** Mientras viaja ese cierre, la orden no se cambia: congela y devuelve con qué soltar. */
  congelar: () => () => void;
  /** Cómo se llaman esos renglones de la orden que tiene el teléfono. */
  nombres: (itemIds: string[]) => string[];
  /** Lo que dice la orden cuando guardar falla: se lee aquí, que es donde está la persona. */
  aviso: string | null;
}

export interface PropsPorCerrar {
  cuenta: CuentaComensal;
  controlador: ControladorCuenta;
  almacenPropina: AlmacenPropina;
  /** Con una cuenta en la mesa nadie cierra la suya (AC-31.13). */
  bloqueada: boolean;
  releerMesa: () => void;
  orden: OrdenParaCerrar;
  onSeguirPidiendo: () => void;
}

/**
 * Antes de cerrar: el desglose con la propina que arranca de su elección por defecto, nunca preseleccionada (AC-37.1, AC-37.2).
 * Cada vez que se abre la página empieza de cero.
 */
export function PorCerrar({ cuenta, controlador, almacenPropina, bloqueada, releerMesa, orden, onSeguirPidiendo }: PropsPorCerrar) {
  const [eleccion, setEleccion] = useState<EleccionPropina | null>(() => eleccionInicial(almacenPropina.leer()));
  const [problema, setProblema] = useState<string | null>(null);
  const [pendientes, setPendientes] = useState(false);
  const [cerrando, setCerrando] = useState(false);
  /** Las notas no se pudieron guardar: no se cerró (AC-10.6). */
  const [sinGuardar, setSinGuardar] = useState(false);
  /** Lo escrito en «Otra» sin «Aplicar»: cuenta como aplicado al cerrar. */
  const pendienteRef: MutableRefObject<(() => EleccionPropina | 'invalida' | null) | null> = useRef(null);
  const propina = calcularPropina(cuenta.consumo_centavos, eleccion);

  async function cerrar(pend: 'confirmar' | 'descartar' | null) {
    if (cerrando) return;
    // Un monto escrito en «Otra» y sin «Aplicar» vale como aplicado; uno inválido no cierra (el selector explica por qué).
    const escrito = pendienteRef.current?.() ?? null;
    if (escrito === 'invalida') return;
    const elegida = escrito ?? eleccion;
    if (escrito) setEleccion(escrito);
    const propinaAlCerrar = calcularPropina(cuenta.consumo_centavos, elegida);
    setCerrando(true);
    setProblema(null);
    setSinGuardar(false);
    if (pend === 'confirmar' && !(await orden.antesDeConfirmar())) {
      setSinGuardar(true);
      setCerrando(false);
      return;
    }
    const soltar = pend === 'confirmar' ? orden.congelar() : undefined;
    const r: ResultadoCuenta = await controlador.cerrar(propinaAlCerrar, pend);
    soltar?.();
    // «Confirmarlos y cerrar» sube el consumo: una propina en porcentaje se recalcula sobre lo que quedó (el PUT vale con la cuenta cerrada).
    if (r.ok && pend === 'confirmar' && elegida?.tipo === 'porcentaje' && r.cuenta.consumo_centavos !== cuenta.consumo_centavos) {
      // Sola, detrás de un cierre que sí se hizo: si el pase cambió entre los dos, no se dice que no se hizo lo que tocó.
      await controlador.cambiarPropina(calcularPropina(r.cuenta.consumo_centavos, elegida) ?? 0, { sigueAOtra: true });
    }
    setCerrando(false);
    if (r.ok) return;
    if (r.motivo === 'pendientes') setPendientes(true);
    else if (r.motivo === 'fuera_del_menu') setProblema(textoFueraDelMenu(orden.nombres(r.itemIds)));
    // Los avisos de red y de límite ya los pinta el controlador.
    else if (r.motivo !== 'sin_conexion' && r.motivo !== 'limite' && r.motivo !== 'credencial' && r.motivo !== 'generico') setProblema(MENSAJES[r.motivo] ?? null);
    // El teléfono no sabía que quedaba una: se pide ya, sin esperar al aviso del canal.
    if (r.motivo === 'cuenta_en_la_mesa') releerMesa();
  }
  // Resuelta la cuenta de la mesa, lo que se le contestó de ella ya no viene al caso.
  const [estabaBloqueada, setEstabaBloqueada] = useState(bloqueada);
  if (estabaBloqueada !== bloqueada) {
    setEstabaBloqueada(bloqueada);
    if (!bloqueada) setProblema(null);
  }
  /** Otra acción de la cuenta va en camino (también un pago que se repite solo): tocar no haría nada, y se ve. */
  const enCamino = cerrando || controlador.ocupado;
  // La tarjeta ya lo dice, con sus dos salidas.
  const problemaALaVista = sinGuardar ? orden.aviso : bloqueada && problema === MENSAJES.cuenta_en_la_mesa ? null : problema;

  return (
    <>
      {/* Debajo de la cuenta de otra persona, hay que decir de quién es ésta. */}
      <Consumo cuenta={cuenta} subtitulo={bloqueada ? 'Lo tuyo' : undefined} />
      {/* Ni propina ni «Cerrar»: hasta que alguien pague la que quedó, el servidor no deja cerrar (AC-31.13). */}
      {bloqueada && (
        <Boton ancho variante="fantasma" onClick={onSeguirPidiendo}>
          Seguir pidiendo
        </Boton>
      )}
      {/* Se esconde, no se desmonta: lo escrito en «Otra» sin «Aplicar» sigue ahí cuando la cuenta de la mesa se resuelve. */}
      <div className={estilos.porCerrar} hidden={bloqueada}>
        <section aria-label="Propina" className={estilos.seccion}>
          <h2 className={estilos.subtitulo}>¿Dejas propina?</h2>
          <p className={estilos.nota}>Es un dato que le mostramos a tu mesero: Carta no cobra ni reparte propinas.</p>
          <SelectorPropina consumoCentavos={cuenta.consumo_centavos} eleccion={eleccion} onElegir={setEleccion} deshabilitado={enCamino} pendienteRef={pendienteRef} />
        </section>
        <Totales consumo={cuenta.consumo_centavos} propina={propina} />
        <p className={estilos.nota}>Es un total estimado: tu mesero lo confirma al cobrar.</p>
        {problemaALaVista && (
          <p className={estilos.aviso} role="alert">
            {problemaALaVista}
          </p>
        )}
        {pendientes ? (
          <section aria-label="Platillos sin confirmar" className={estilos.seccion}>
            <p className={estilos.aviso} role="alert">
              Tienes platillos sin confirmar en tu orden. ¿Qué hacemos con ellos?
            </p>
            <Boton ancho disabled={enCamino} onClick={() => void cerrar('confirmar')}>
              Confirmarlos y cerrar mi cuenta
            </Boton>
            <Boton ancho variante="secundario" disabled={enCamino} onClick={() => void cerrar('descartar')}>
              Descartarlos y cerrar mi cuenta
            </Boton>
            <Boton ancho variante="fantasma" disabled={cerrando} onClick={() => setPendientes(false)}>
              Volver
            </Boton>
          </section>
        ) : (
          <>
            <Boton ancho cargando={enCamino} conservarFoco onClick={() => void cerrar(null)}>
              Cerrar mi cuenta
            </Boton>
            <Boton ancho variante="fantasma" disabled={cerrando} onClick={onSeguirPidiendo}>
              Seguir pidiendo
            </Boton>
          </>
        )}
      </div>
    </>
  );
}
