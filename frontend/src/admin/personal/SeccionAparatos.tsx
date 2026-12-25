import { useEffect, useMemo, useRef, useState } from 'react';

import { Boton } from '../../compartido/componentes';
import c from '../gestion/Gestion.module.css';
import { seUsaConElDedo, type Aparato, type ServicioAparatos } from './aparatos';
import { HojaAprobar, HojaBajaAparato, HojaDescartarCodigos, HojaRenombrarAparato } from './HojaAparato';
import { fechaDe, haceCuanto, venceDe } from './tiempoAparatos';
import { useAparatos } from './useAparatos';

type Hoja = { tipo: 'aprobar' } | { tipo: 'descartar' } | { tipo: 'renombrar' | 'baja'; id: string };

function FilaAparato({
  aparato,
  ahora,
  ocupado,
  alRenombrar,
  alBaja,
}: {
  aparato: Aparato;
  ahora: number;
  ocupado: boolean;
  alRenombrar: (a: Aparato) => void;
  alBaja: (a: Aparato) => void;
}) {
  return (
    <li className={c.tarjeta} aria-busy={ocupado || undefined} aria-label={aparato.nombre}>
      <div className={c.cuerpo}>
        <h3 className={c.nombre}>{aparato.nombre}</h3>
        <p className={c.detalle}>Autorizado el {fechaDe(aparato.autorizado_en)}</p>
        <p className={c.detalle}>
          Usado {haceCuanto(aparato.ultimo_uso_en, ahora)}
          {aparato.ultima_persona ? ` · Entró ${aparato.ultima_persona.nombre}` : ' · Nadie ha entrado todavía'}
        </p>
        <p className={c.detalle}>Vence el {venceDe(aparato.vence_en)} si no se usa</p>
      </div>
      <div className={c.acciones}>
        <Boton variante="secundario" compacto disabled={ocupado} onClick={() => alRenombrar(aparato)} aria-label={`Renombrar ${aparato.nombre}`}>
          Renombrar
        </Boton>
        <Boton variante="fantasma" compacto disabled={ocupado} onClick={() => alBaja(aparato)} aria-label={`Dar de baja ${aparato.nombre}`}>
          Dar de baja
        </Boton>
      </div>
    </li>
  );
}

/** Si el teléfono no salió del panel en este rato (sin red, o se detuvo la carga), el botón vuelve a servir [supuesto]. */
const ESPERA_DE_SALIDA_MS = 8000;

/**
 * «Usar este teléfono» (AC-41.15): pide el enlace y lo abre aquí mismo, en la misma pestaña. Sigue ocupado hasta salir, para
 * que un segundo toque no venza el enlace que ya se está abriendo; al volver con «atrás» sirve otra vez.
 */
function UsarEsteTelefono({ disabled, pedirEnlace, alVolver, abrir }: { disabled: boolean; pedirEnlace: () => Promise<string | null>; alVolver: () => void; abrir: (enlace: string) => void }) {
  const [ocupado, setOcupado] = useState(false);
  const enVuelo = useRef(false);
  const reloj = useRef<ReturnType<typeof setTimeout>>();
  const volver = useRef(alVolver);
  volver.current = alVolver;
  const soltar = () => {
    clearTimeout(reloj.current);
    enVuelo.current = false;
    setOcupado(false);
  };
  useEffect(() => {
    // El navegador guardó la página entera al salir: vuelve tal cual, con el botón ocupado y la lista de antes.
    const alMostrar = (ev: PageTransitionEvent) => {
      if (!ev.persisted) return;
      soltar();
      volver.current();
    };
    window.addEventListener('pageshow', alMostrar);
    return () => {
      window.removeEventListener('pageshow', alMostrar);
      clearTimeout(reloj.current);
    };
  }, []);
  async function usar() {
    if (enVuelo.current) return;
    enVuelo.current = true;
    setOcupado(true);
    const enlace = await pedirEnlace();
    if (enlace === null) return soltar();
    reloj.current = setTimeout(soltar, ESPERA_DE_SALIDA_MS);
    abrir(enlace);
  }
  return (
    <Boton compacto variante="secundario" disabled={disabled} cargando={ocupado} conservarFoco onClick={() => void usar()}>
      Usar este teléfono
    </Boton>
  );
}

/**
 * Aparatos autorizados del personal (US-41, ADR-019), dentro de la pantalla Personal. El contrato no
 * dice si quien mira es el propietario: la sección se pinta sólo si la lista responde 200; con 404 no se
 * pinta nada (ni título ni error) y no se reintenta.
 */
export function SeccionAparatos({
  servicio,
  rid,
  ahora = () => Date.now(),
  abrir = (enlace) => window.location.assign(enlace),
}: {
  servicio: ServicioAparatos;
  rid: string;
  ahora?: () => number;
  abrir?: (enlace: string) => void;
}) {
  const a = useAparatos(servicio, rid);
  const [conElDedo] = useState(seUsaConElDedo);
  const [hoja, setHoja] = useState<Hoja | null>(null);
  const [confirmacion, setConfirmacion] = useState<string | null>(null);
  const enHoja = useMemo(
    () => (hoja && (hoja.tipo === 'renombrar' || hoja.tipo === 'baja') ? (a.aparatos.find((x) => x.id === hoja.id) ?? null) : null),
    [hoja, a.aparatos],
  );

  if (a.estado.tipo === 'oculto') return null;
  // Hasta saber que responde 200 no se pinta nada: un gerente no ve aparecer el título y desaparecer.
  if (a.estado.tipo === 'cargando' && a.estado.primera) return null;
  if (a.estado.tipo === 'cargando') {
    return (
      <section aria-label="Aparatos autorizados" aria-busy="true">
        <h2 className={c.subtitulo}>Aparatos autorizados</h2>
        <p className={c.vacio} role="status">
          Cargando los aparatos…
        </p>
      </section>
    );
  }
  if (a.estado.tipo === 'error') {
    return (
      <section aria-label="Aparatos autorizados">
        <h2 className={c.subtitulo}>Aparatos autorizados</h2>
        <div className={c.aviso} role="alert">
          <span>{a.estado.mensaje}</span>
          <Boton compacto variante="secundario" onClick={a.reintentar}>
            Reintentar
          </Boton>
        </div>
      </section>
    );
  }

  const lleno = a.aparatos.length >= a.maximo;
  const momento = ahora();
  return (
    <section aria-label="Aparatos autorizados" className={c.seccionAparatos}>
      <h2 className={c.subtitulo}>
        Aparatos autorizados ({a.aparatos.length} de {a.maximo})
      </h2>
      <p className={c.ayuda}>
        El personal sólo entra con su PIN desde un aparato que tú autorizaste. Quien abra la pantalla en otro verá un código para que lo apruebes aquí.
      </p>
      <div className={c.barra}>
        <Boton compacto disabled={lleno} onClick={() => setHoja({ tipo: 'aprobar' })}>
          Autorizar un aparato
        </Boton>
        {conElDedo && <UsarEsteTelefono disabled={lleno} pedirEnlace={a.pedirEnlace} alVolver={() => void a.releer()} abrir={abrir} />}
      </div>
      {conElDedo && (
        <p className={c.ayuda}>
          «Usar este teléfono» abre aquí la entrada del personal, sin código. En un iPhone, el ícono de Carta en la pantalla de inicio se autoriza aparte, con un código.
        </p>
      )}
      {lleno && (
        <p className={c.ayuda} role="status">
          Ya tienes {a.maximo} aparatos autorizados. Da de baja uno antes de autorizar otro.
        </p>
      )}

      {confirmacion && (
        <div className={c.exito} role="status">
          <span>{confirmacion}</span>
          <button type="button" className={c.cerrarAviso} onClick={() => setConfirmacion(null)} aria-label="Cerrar aviso">
            <span aria-hidden="true">×</span>
          </button>
        </div>
      )}
      {a.nota && (
        <div className={c.exito} role="status">
          <span>{a.nota}</span>
          <button type="button" className={c.cerrarAviso} onClick={a.descartarNota} aria-label="Cerrar aviso">
            <span aria-hidden="true">×</span>
          </button>
        </div>
      )}
      {a.aviso && (
        <div className={c.aviso} role="alert">
          <span>{a.aviso}</span>
          <button type="button" className={c.cerrarAviso} onClick={a.descartarAviso} aria-label="Cerrar aviso">
            <span aria-hidden="true">×</span>
          </button>
        </div>
      )}

      {a.pendientes > 0 && (
        <div className={c.pendientes}>
          <p className={c.ayuda} role="status">
            {a.pendientes === 1 ? '1 código espera aprobación.' : `${a.pendientes} códigos esperan aprobación.`}
          </p>
          <Boton variante="secundario" compacto onClick={() => setHoja({ tipo: 'descartar' })}>
            Descartar los códigos pendientes
          </Boton>
        </div>
      )}

      {a.aparatos.length === 0 ? (
        <p className={c.vacio} role="status">
          Aún no hay aparatos autorizados. Abre la entrada del personal en un teléfono o tablet y escribe aquí el código que muestre.
        </p>
      ) : (
        <ul className={c.lista} aria-label="Aparatos autorizados">
          {a.aparatos.map((x) => (
            <FilaAparato
              key={x.id}
              aparato={x}
              ahora={momento}
              ocupado={a.ocupados.has(x.id)}
              alRenombrar={(y) => setHoja({ tipo: 'renombrar', id: y.id })}
              alBaja={(y) => setHoja({ tipo: 'baja', id: y.id })}
            />
          ))}
        </ul>
      )}

      {hoja?.tipo === 'aprobar' && (
        <HojaAprobar
          alAprobar={async (datos) => {
            const nuevo = await a.aprobar(datos);
            setConfirmacion(`Listo: «${nuevo.nombre}» ya puede mostrar la lista de nombres.`);
          }}
          alCerrar={() => setHoja(null)}
        />
      )}
      {hoja?.tipo === 'descartar' && (
        <HojaDescartarCodigos
          pendientes={a.pendientes}
          alConfirmar={async () => {
            await a.descartarPendientes();
            setConfirmacion('Descartamos los códigos pendientes.');
          }}
          alCerrar={() => setHoja(null)}
        />
      )}
      {hoja?.tipo === 'renombrar' && enHoja && (
        <HojaRenombrarAparato aparato={enHoja} alGuardar={(nombre) => a.renombrar(enHoja.id, nombre)} alCerrar={() => setHoja(null)} />
      )}
      {hoja?.tipo === 'baja' && enHoja && (
        <HojaBajaAparato
          aparato={enHoja}
          alCerrar={() => setHoja(null)}
          alConfirmar={() => {
            const nombre = enHoja.nombre;
            setHoja(null);
            void a.darDeBaja(enHoja.id).then((hecho) => {
              if (hecho) setConfirmacion(`«${nombre}» ya no está autorizado.`);
            });
          }}
        />
      )}
    </section>
  );
}
