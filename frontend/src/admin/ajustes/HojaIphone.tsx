// «Conectar un iPhone» (AC-45.10): la dirección de la página de avisos, el código que sale allá y el número que le llega.
// Ni el código ni el número se guardan ni van en ninguna dirección.
import { useEffect, useRef, useState, type FormEvent } from 'react';

import type { Prueba, ServicioAvisos } from '../../avisos/servicio';
import { Boton, HojaInferior } from '../../compartido/componentes';
import { estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import { Campo } from '../alta/Campo';
import c from '../gestion/Gestion.module.css';
import { mensajeDe } from '../gestion/mensajes';
import { conPlazo } from '../gestion/plazo';
import estilos from './Avisos.module.css';
import { advertenciaDelCodigo, esRechazo } from './avisosTextos';
import { QrDeAvisos } from './QrDeAvisos';
import type { ListaDeTelefonos } from './useTelefonos';

/** Cuánto se espera el número antes de ofrecer mandar otro (Spec 007 §2). */
export const PARA_MANDAR_OTRA_MS = 30_000;

export type PasoIphone =
  | { paso: 'codigo' }
  /** `salio`: lo que contestó el servidor del aviso con el número, si se sabe. */
  | { paso: 'numero'; telefonoId: string; salio?: Prueba['salio'] }
  | { paso: 'listo' };

interface Props {
  servicio: ServicioAvisos;
  lista: ListaDeTelefonos;
  restaurante: { id: string; nombre: string };
  /** `null`: cerrada. */
  paso: PasoIphone | null;
  cambiar(paso: PasoIphone | null): void;
  /** La dirección de la página de avisos. */
  direccion?: string;
}

export function HojaIphone({ servicio, lista, restaurante, paso, cambiar, direccion = `${window.location.origin}/admin/avisos/` }: Props) {
  return (
    <HojaInferior abierta={paso !== null} onCerrar={() => cambiar(null)} titulo="Conectar un iPhone">
      {paso?.paso === 'codigo' && <ConCodigo servicio={servicio} lista={lista} restaurante={restaurante} cambiar={cambiar} direccion={direccion} />}
      {paso?.paso === 'numero' && <ConNumero key={paso.telefonoId} servicio={servicio} lista={lista} restaurante={restaurante} cambiar={cambiar} telefonoId={paso.telefonoId} salio={paso.salio} />}
      {paso?.paso === 'listo' && (
        <>
          <p className={c.exito} role="status">
            Activado. Ese iPhone ya recibe tus avisos.
          </p>
          <Boton ancho onClick={() => cambiar(null)}>
            Listo
          </Boton>
        </>
      )}
    </HojaInferior>
  );
}

type Comunes = Pick<Props, 'servicio' | 'lista' | 'restaurante' | 'cambiar'>;

/** Si la hoja se cerró mientras llegaba una respuesta, esa respuesta ya no la vuelve a abrir. */
function useSigueAbierta() {
  const abierta = useRef(true);
  useEffect(() => {
    abierta.current = true;
    return () => void (abierta.current = false);
  }, []);
  return abierta;
}

const TEXTO_DEL_NUMERO = {
  si: 'A tu iPhone le llegó un aviso «Prueba» con un número de dos cifras.',
  no: 'El aviso con el número no salió. Toca «Mandar otra».',
  duda: 'Mira tu iPhone: debe llegarle un aviso «Prueba» con un número de dos cifras.',
};

function ConCodigo({ servicio, lista, restaurante, cambiar, direccion }: Comunes & { direccion: string }) {
  const [codigo, setCodigo] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abierta = useSigueAbierta();

  async function enviar(evento: FormEvent) {
    evento.preventDefault();
    if (enviando || !codigo.trim()) return;
    setEnviando(true);
    setError(null);
    // Los que ya esperaban: si no llega la respuesta, uno nuevo en la lista es el de este código.
    const antes = new Set(lista.datos?.telefonos.map((t) => t.id));
    try {
      const prueba = await conPlazo((signal) => servicio.conCodigo(restaurante.id, codigo.trim(), signal));
      void lista.releer();
      if (!abierta.current) return;
      if (prueba.telefono) return cambiar({ paso: 'numero', telefonoId: prueba.telefono.id, salio: prueba.salio });
      setError('Ese iPhone ya no está esperando. Pide otro código en él.');
    } catch (fallo) {
      if (esRechazo(fallo)) {
        setError(mensajeDe(fallo, 'Ese código no sirve.'));
      } else {
        const ahora = await lista.releer();
        if (!abierta.current) return;
        const nuevo = ahora?.telefonos.find((t) => t.estado === 'espera_numero' && !antes.has(t.id));
        if (nuevo) return cambiar({ paso: 'numero', telefonoId: nuevo.id });
        setError('No sabemos si el código se usó. Si al iPhone le llegó un número, cierra y búscalo en la lista; si no, pide otro código en él.');
      }
    }
    setEnviando(false);
  }

  return (
    <form onSubmit={enviar} noValidate className={estilos.pasos}>
      <p>1. En tu iPhone, abre esta dirección en Safari:</p>
      <p className={estilos.direccion}>{direccion}</p>
      <QrDeAvisos direccion={direccion} />
      <a className={c.enlaceTocable} href="/admin/avisos/" target="_blank" rel="noopener">
        Abrir en este teléfono
      </a>
      <p>2. Sigue los pasos, toca «Activar» y copia el código que sale.</p>
      <p>3. Escríbelo aquí.</p>
      <p className={c.ayuda}>{advertenciaDelCodigo(restaurante.nombre)}</p>
      <Campo
        etiqueta="Código del iPhone"
        value={codigo}
        onChange={(ev) => setCodigo(ev.target.value)}
        maxLength={16}
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        readOnly={enviando}
        error={error}
      />
      <Boton type="submit" ancho conservarFoco cargando={enviando} disabled={!codigo.trim() && !enviando}>
        Conectar
      </Boton>
    </form>
  );
}

function ConNumero({ servicio, lista, restaurante, cambiar, telefonoId, salio }: Comunes & { telefonoId: string; salio?: Prueba['salio'] }) {
  const [numero, setNumero] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [otra, setOtra] = useState(false);
  const [como, setComo] = useState<keyof typeof TEXTO_DEL_NUMERO>(salio === 'si' || salio === 'no' ? salio : 'duda');
  const abierta = useSigueAbierta();
  const [mandando, setMandando] = useState(false);
  const [ronda, setRonda] = useState(0);

  useEffect(() => {
    setOtra(false);
    const reloj = setTimeout(() => setOtra(true), PARA_MANDAR_OTRA_MS);
    return () => clearTimeout(reloj);
  }, [ronda]);

  async function confirmar(evento: FormEvent) {
    evento.preventDefault();
    if (enviando || numero.length !== 2) return;
    setEnviando(true);
    setError(null);
    setAviso(null);
    try {
      await conPlazo((signal) => servicio.numero(restaurante.id, telefonoId, numero, signal));
      void lista.releer();
      if (abierta.current) cambiar({ paso: 'listo' });
      return;
    } catch (fallo) {
      if (esRechazo(fallo)) {
        const quedan = fallo.detalles['quedan'];
        if (fallo.codigo === 'NUMERO_INCORRECTO' && typeof quedan === 'number') {
          setError(quedan > 0 ? `Ese no es. Te quedan ${quedan} intentos.` : 'Ese no es y ya no quedan intentos. Pide otro código en el iPhone.');
          if (quedan === 0) void lista.releer();
        } else {
          setError(mensajeDe(fallo, 'No pudimos confirmar ese número.'));
          void lista.releer();
        }
        setNumero('');
      } else {
        const ahora = await lista.releer();
        if (!abierta.current) return;
        if (ahora?.telefonos.some((t) => t.id === telefonoId && t.estado === 'conectado')) return cambiar({ paso: 'listo' });
        setAviso('No sabemos si quedó. Toca «Confirmar» otra vez.');
      }
    }
    setEnviando(false);
  }

  async function mandarOtra() {
    if (mandando) return;
    setMandando(true);
    setError(null);
    setAviso(null);
    try {
      const prueba = await conPlazo((signal) => servicio.probar(restaurante.id, telefonoId, signal));
      if (prueba.salio === 'ya_no_existe') setError('Ese iPhone ya no está esperando. Pide otro código en él.');
      else {
        setAviso(prueba.salio === 'no' ? 'No salió. Inténtalo en un momento.' : 'Mandamos otra. Mira ese iPhone.');
        if (prueba.salio !== 'no') setComo('duda');
      }
    } catch (fallo) {
      if (esRechazo(fallo)) setError(mensajeDe(fallo, 'No pudimos mandar otra.'));
      else setAviso('No sabemos si salió. Mira tu iPhone.');
    }
    setNumero('');
    setRonda((r) => r + 1);
    setMandando(false);
    void lista.releer();
  }

  return (
    <form onSubmit={confirmar} noValidate className={estilos.pasos}>
      <p className={e.texto}>{TEXTO_DEL_NUMERO[como]}</p>
      <Campo
        etiqueta="Número que llegó al iPhone"
        value={numero}
        onChange={(ev) => setNumero(ev.target.value.replace(/\D/g, '').slice(0, 2))}
        inputMode="numeric"
        autoComplete="off"
        readOnly={enviando}
        error={error}
      />
      {aviso && (
        <p className={c.ayuda} role="status">
          {aviso}
        </p>
      )}
      <Boton type="submit" ancho conservarFoco cargando={enviando} disabled={numero.length !== 2 && !enviando}>
        Confirmar
      </Boton>
      {(otra || como === 'no') && (
        <Boton variante="fantasma" ancho conservarFoco cargando={mandando} onClick={() => void mandarOtra()}>
          ¿No llegó? Mandar otra
        </Boton>
      )}
    </form>
  );
}
