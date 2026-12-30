// Ajustes → Avisos (Spec 007 §2): los teléfonos del dueño, activar el que tiene en la mano y conectar un iPhone.
//
// Quitar y conectar cambian algo en otro aparato: sin respuesta se vigila si quedó y nunca se dice «no se pudo».
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';

import { huellaDeCuenta, leerMarca, ponerMarca, quitarEsteTelefono, quitarMarca } from '../../avisos/esteTelefono';
import { aparato, datosDe, pedirPermiso, puedeAvisar, suscribirDeNuevo } from '../../avisos/navegador';
import type { ServicioAvisos, Telefono } from '../../avisos/servicio';
import { CAMBIALO_EN_LOS_AJUSTES, NO_SE_PUDO_ACTIVAR, NO_TE_VA_A_AVISAR, renglonesDeBateria, SIN_CONFIRMACION, YA_NO_RECIBE } from '../../avisos/textos';
import { Boton, HojaInferior } from '../../compartido/componentes';
import { useEsteTelefono } from '../avisos/EsteTelefono';
import c from '../gestion/Gestion.module.css';
import { mensajeDe } from '../gestion/mensajes';
import { conPlazo } from '../gestion/plazo';
import estilos from './Avisos.module.css';
import { CLASE, COMO_AVISAMOS, comoEsta, esRechazo, porDondeTeAvisamos } from './avisosTextos';
import { HojaIphone, type PasoIphone } from './HojaIphone';
import type { Correo } from './servicio';
import { useTelefonos, type ListaDeTelefonos } from './useTelefonos';

export const CADA_CUANTO_MIRA_MS = 2_000;
/** Cuánto se espera la confirmación del teléfono antes de decir que no llegó (AC-45.8). */
export const PARA_CONFIRMAR_MS = 30_000;
/** Mientras no se sabe si un teléfono se quitó, cada cuánto se vuelve a mirar. */
export const VIGILAR_QUITADO_MS = 5_000;

const esperar = (ms: number) => new Promise<void>((resolver) => setTimeout(resolver, ms));

export interface PropsAvisos {
  servicio: ServicioAvisos;
  restaurante: { id: string; nombre: string };
  correo: Correo | null;
  /** Sólo el dueño activa y conecta (AC-45.6). */
  esDueno: boolean;
  /** El correo de la cuenta: su huella dice de quién es lo que se activó aquí. */
  cuenta: string;
}

export function AvisosDeAjustes({ servicio, restaurante, correo, esDueno, cuenta }: PropsAvisos) {
  const lista = useTelefonos(servicio);
  const [hoja, setHoja] = useState<PasoIphone | null>(null);
  /** Lo que se dice de la lista vive aquí: quitar el último teléfono no puede llevarse el «Teléfono quitado.». */
  const [aviso, setAviso] = useState<string | null>(null);
  const titulo = useRef<HTMLHeadingElement>(null);
  const { hash } = useLocation();
  const { datos } = lista;
  const conLlave = !!datos?.llave_publica;
  const telefonos = datos?.telefonos ?? [];
  const seVe = !lista.oculta && (datos ? telefonos.length > 0 || (esDueno && conLlave) || aviso !== null : lista.sinLeer);

  // Desde «Activar» o desde Pedidos se llega a `#avisos`: la sección llega después que la pantalla.
  useEffect(() => {
    if (!seVe || hash !== '#avisos') return;
    titulo.current?.scrollIntoView?.({ block: 'start' });
    titulo.current?.focus();
  }, [seVe, hash]);

  if (!seVe) return null;
  return (
    <section id="avisos" className={c.seccion} aria-labelledby="titulo-avisos">
      <h2 id="titulo-avisos" ref={titulo} tabIndex={-1} className={c.subtitulo}>
        Avisos
      </h2>
      {conLlave && <p className={c.ayuda}>{COMO_AVISAMOS}</p>}
      {/* Apagados (sin llave): los teléfonos siguen en la lista, y «Conectado» a secas diría que van a sonar. */}
      {datos && !conLlave && <p role="status">Por ahora los avisos están apagados: estos teléfonos no van a sonar.</p>}
      {!datos && (
        <>
          <p className={c.error} role="alert">
            No pudimos leer tus teléfonos.
          </p>
          <Boton variante="secundario" ancho onClick={() => void lista.releer()}>
            Reintentar
          </Boton>
        </>
      )}
      {datos && (
        <>
          {esDueno && conLlave && <EsteAparato servicio={servicio} lista={lista} restaurante={restaurante} correo={correo} cuenta={cuenta} />}
          <Telefonos aviso={aviso} setAviso={setAviso} servicio={servicio} lista={lista} restaurante={restaurante} esDueno={esDueno} conectarNumero={(telefonoId) => setHoja({ paso: 'numero', telefonoId })} />
          {esDueno && conLlave && (
            <>
              <Boton variante="secundario" ancho onClick={() => setHoja({ paso: 'codigo' })}>
                Conectar un iPhone
              </Boton>
              <HojaIphone servicio={servicio} lista={lista} restaurante={restaurante} paso={hoja} cambiar={setHoja} />
            </>
          )}
        </>
      )}
    </section>
  );
}

type Resultado = { tipo: 'activado' } | { tipo: 'fallo'; texto: string } | null;

/** El teléfono que se tiene en la mano: sólo un Android se activa desde el panel. */
function EsteAparato({ servicio, lista, restaurante, correo, cuenta }: Omit<PropsAvisos, 'esDueno'> & { lista: ListaDeTelefonos }) {
  const { como, revisar } = useEsteTelefono();
  const [activando, setActivando] = useState(false);
  const [resultado, setResultado] = useState<Resultado>(null);
  const vivo = useRef(true);
  useEffect(() => {
    vivo.current = true;
    return () => void (vivo.current = false);
  }, []);

  // Una respuesta nueva que ya no diga «te avisa» (se quitó, se perdió el permiso) apaga el «Activado».
  useEffect(() => {
    if (como && como.estado !== 'te-avisa') setResultado((antes) => (antes?.tipo === 'activado' ? null : antes));
  }, [como]);

  // Los 30 segundos son de reloj: con la red colgada, contar vueltas los alargaba a minutos.
  const confirmacion = useCallback(
    async (destino: string) => {
      const fin = Date.now() + PARA_CONFIRMAR_MS;
      while (vivo.current && Date.now() < fin) {
        await esperar(Math.min(CADA_CUANTO_MIRA_MS, fin - Date.now()));
        const conectado = await Promise.race([
          conPlazo((signal) => servicio.este(destino, signal)).then(
            (r) => r.conectado,
            () => false, // Se vuelve a preguntar.
          ),
          esperar(Math.max(0, fin - Date.now())).then(() => false),
        ]);
        if (conectado) return true;
      }
      return false;
    },
    [servicio],
  );

  if (aparato() !== 'android') {
    return <p className={c.ayuda}>Para un teléfono Android, abre tu panel en ese teléfono y entra a Ajustes → Avisos.</p>;
  }
  // Lo dice el navegador en cada pintado: quien lo permite en los ajustes y vuelve ya no lee que no le avisa.
  if (!puedeAvisar() || Notification.permission === 'denied') {
    // Con la marca de activado, un Android de la lista puede ser éste; un iPhone nunca.
    const conOtro = !!lista.datos?.telefonos.some((t) => t.estado === 'conectado' && (t.clase === 'iphone' || !leerMarca()?.activado));
    return (
      <p role="status">
        {NO_TE_VA_A_AVISAR} {porDondeTeAvisamos(correo, conOtro)} {puedeAvisar() ? CAMBIALO_EN_LOS_AJUSTES : 'Prueba con Chrome, al día.'}
      </p>
    );
  }
  if (como?.estado === 'te-avisa' || resultado?.tipo === 'activado') {
    return (
      <>
        <p className={c.exito} role="status">
          {resultado?.tipo === 'activado' ? 'Activado. Este teléfono ya recibe tus avisos.' : 'Este teléfono te avisa.'}
        </p>
        {renglonesDeBateria().map((renglon) => (
          <p key={renglon} className={c.ayuda}>
            {renglon}
          </p>
        ))}
      </>
    );
  }
  // Sin saber, y habiendo activado antes, no se ofrece: quizá sigue recibiendo (AC-45.24).
  if (!como || (como.estado === 'sin-saber' && leerMarca()?.activado)) return null;

  async function activar() {
    const llave = lista.datos?.llave_publica;
    if (!llave) return;
    setResultado(null);
    setActivando(true);
    try {
      // Antes de cualquier espera: es la respuesta al toque.
      if (!(await pedirPermiso())) {
        if (Notification.permission !== 'denied') setResultado({ tipo: 'fallo', texto: 'Sin el permiso no podemos avisarte.' });
        return;
      }
      const suscripcion = await suscribirDeNuevo(llave);
      const datos = datosDe(suscripcion);
      // La marca va antes: si la respuesta se pierde y entra otra cuenta, sabrá que hay algo que quitar.
      const huella = await huellaDeCuenta(cuenta);
      ponerMarca({ cuenta: huella, activado: false });
      try {
        const prueba = await conPlazo((signal) => servicio.activar(restaurante.id, datos, signal));
        if (prueba.salio === 'ya_no_existe') {
          setResultado({ tipo: 'fallo', texto: SIN_CONFIRMACION });
          return;
        }
      } catch (fallo) {
        if (esRechazo(fallo)) {
          await suscripcion.unsubscribe().catch(() => false);
          quitarMarca();
          setResultado({ tipo: 'fallo', texto: fallo.codigo === 'AVISOS_NO_DISPONIBLES' ? NO_SE_PUDO_ACTIVAR : mensajeDe(fallo, NO_SE_PUDO_ACTIVAR) });
          return;
        }
        // Sin respuesta quizá sí quedó y la de prueba viene en camino: se pregunta.
      }
      if (await confirmacion(datos.destino)) {
        ponerMarca({ cuenta: huella, activado: true });
        if (vivo.current) setResultado({ tipo: 'activado' });
      } else if (vivo.current) {
        setResultado({ tipo: 'fallo', texto: SIN_CONFIRMACION });
      }
      await Promise.all([lista.releer(), revisar()]);
    } catch {
      setResultado({ tipo: 'fallo', texto: 'No pudimos activar los avisos en este teléfono. Inténtalo otra vez.' });
    } finally {
      if (vivo.current) setActivando(false);
    }
  }

  return (
    <>
      {como.estado === 'ya-no-recibe' && !resultado && <p role="status">{YA_NO_RECIBE}</p>}
      {resultado?.tipo === 'fallo' && (
        <p className={c.error} role="alert">
          {resultado.texto}
        </p>
      )}
      <Boton ancho conservarFoco cargando={activando} onClick={() => void activar()}>
        Activar en este teléfono
      </Boton>
      {activando && (
        <p className={c.ayuda} role="status">
          Esperando a que tu teléfono confirme…
        </p>
      )}
    </>
  );
}

interface PropsTelefonos {
  servicio: ServicioAvisos;
  lista: ListaDeTelefonos;
  restaurante: { id: string };
  esDueno: boolean;
  conectarNumero(telefonoId: string): void;
  aviso: string | null;
  setAviso(texto: string | null): void;
}

function Telefonos({ servicio, lista, restaurante, esDueno, conectarNumero, aviso, setAviso }: PropsTelefonos) {
  const { como, revisar } = useEsteTelefono();
  const [porQuitar, setPorQuitar] = useState<Telefono | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  /** El que no se sabe si se quitó: se vigila hasta que la lista lo diga. */
  const [duda, setDuda] = useState<string | null>(null);
  const telefonos = lista.datos?.telefonos ?? [];
  const conLlave = !!lista.datos?.llave_publica;
  const miId = como?.estado === 'te-avisa' ? como.telefonoId : null;
  const { releer } = lista;

  useEffect(() => {
    if (!duda || lista.datos?.telefonos.some((t) => t.id === duda)) return;
    setDuda(null);
    setAviso('Teléfono quitado.');
    void revisar();
  }, [duda, lista.datos, revisar]);

  // Se rearma tras cada lectura, salga o no: una que falla no puede dejar la duda sin vigilar.
  useEffect(() => {
    if (!duda) return;
    let sigue = true;
    let reloj: ReturnType<typeof setTimeout>;
    const mirar = () => {
      reloj = setTimeout(() => void releer().finally(() => sigue && mirar()), VIGILAR_QUITADO_MS);
    };
    mirar();
    return () => {
      sigue = false;
      clearTimeout(reloj);
    };
  }, [duda, releer]);

  async function quitar(t: Telefono) {
    setPorQuitar(null);
    setOcupado(t.id);
    setDuda(null);
    setAviso(null);
    try {
      await conPlazo((signal) => servicio.quitar(t.id, signal));
      // El que se quitó es el que tiene en la mano: que el navegador también se dé de baja.
      if (t.id === miId) {
        await quitarEsteTelefono(servicio);
        // Lo quitó a propósito y Carta ya no lo tiene: aunque el navegador tarde, no se le dirá «ya no recibe».
        quitarMarca();
      }
      setAviso('Teléfono quitado.');
    } catch (fallo) {
      if (esRechazo(fallo) && fallo.estado === 404) setAviso('Teléfono quitado.');
      else if (esRechazo(fallo)) setAviso(mensajeDe(fallo, 'No pudimos quitarlo.'));
      else {
        setDuda(t.id);
        setAviso('No sabemos si se quitó. Lo estamos comprobando.');
      }
    }
    await releer();
    void revisar();
    setOcupado(null);
  }

  async function probar(t: Telefono) {
    setOcupado(t.id);
    setDuda(null);
    setAviso(null);
    try {
      const prueba = await conPlazo((signal) => servicio.probar(restaurante.id, t.id, signal));
      setAviso(
        {
          si: 'Le mandamos una de prueba. Mira ese teléfono.',
          quiza: 'No sabemos si salió. Mira ese teléfono.',
          no: 'No salió. Inténtalo en un momento.',
          ya_no_existe: 'Ese teléfono ya no recibe avisos y lo quitamos de la lista.',
        }[prueba.salio],
      );
    } catch (fallo) {
      setAviso(esRechazo(fallo) ? mensajeDe(fallo, 'No pudimos mandarla.') : 'No sabemos si salió. Mira ese teléfono.');
    }
    await releer();
    setOcupado(null);
  }

  return (
    <>
      {telefonos.length === 0 ? (
        <p className={c.ayuda}>Todavía no tienes ningún teléfono conectado.</p>
      ) : (
        <ul className={estilos.lista}>
          {telefonos.map((t) => (
            <li key={t.id} className={estilos.telefono} aria-label={`${CLASE[t.clase]}${t.id === miId ? ', este teléfono' : ''}`}>
              <strong>
                {CLASE[t.clase]}
                {t.id === miId && ' · este teléfono'}
              </strong>
              <span className={c.ayuda}>{comoEsta(t)}</span>
              <div className={estilos.acciones}>
                {esDueno && conLlave && t.estado === 'conectado' && (
                  <Boton variante="secundario" compacto conservarFoco cargando={ocupado === t.id} onClick={() => void probar(t)}>
                    Mandar una de prueba
                  </Boton>
                )}
                {esDueno && conLlave && t.estado === 'espera_numero' && (
                  <Boton variante="secundario" compacto onClick={() => conectarNumero(t.id)}>
                    Escribir el número
                  </Boton>
                )}
                <Boton variante="fantasma" compacto disabled={ocupado !== null} onClick={() => setPorQuitar(t)}>
                  Quitar
                </Boton>
              </div>
            </li>
          ))}
        </ul>
      )}
      {aviso && (
        <p className={c.ayuda} role="status">
          {aviso}
        </p>
      )}
      <HojaInferior abierta={porQuitar !== null} onCerrar={() => setPorQuitar(null)} titulo={porQuitar ? `¿Quitar este ${CLASE[porQuitar.clase]}?` : ''}>
        <p>Dejará de recibir avisos. Para volver a usarlo hay que conectarlo otra vez.</p>
        <Boton ancho onClick={() => porQuitar && void quitar(porQuitar)}>
          Sí, quitarlo
        </Boton>
      </HojaInferior>
    </>
  );
}
