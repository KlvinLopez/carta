import { useEffect, useRef, useState, type FormEvent } from 'react';

import { Boton } from '../../compartido/componentes';
import { HojaInferior } from '../../compartido/componentes/HojaInferior';
import { ErrorApi } from '../../compartido/http';
import { Campo } from '../alta/Campo';
import c from '../gestion/Gestion.module.css';
import { errorDeCampo, largoEnPuntos, mensajeDe } from '../gestion/mensajes';
import { TOPES_APARATOS, type Aparato } from './aparatos';
import { hayLectorQr, iniciarLectura, type Lectura, type MotivoSinCamara } from './camara';

export const AVISO_DE_SEGURIDAD =
  'Aprueba sólo un código que veas en un aparato que tengas enfrente. Carta nunca te va a pedir un código.';

const errorNombreLargo = `El nombre admite hasta ${TOPES_APARATOS.nombre} caracteres.`;

const ESCRIBE = 'Escribe el código que ves en el aparato.';
/** Por qué no se puede usar la cámara (AC-43.20). El campo del código está siempre arriba. */
const SIN_CAMARA: Record<MotivoSinCamara, string> = {
  'sin-lector': `Este navegador no lee códigos con la cámara. ${ESCRIBE}`,
  denegado: 'El navegador tiene bloqueada la cámara. Permítela en los ajustes del sitio o escribe el código que ves en el aparato.',
  'sin-camara': `No encontramos una cámara en este equipo. ${ESCRIBE}`,
  ocupada: 'Otra aplicación está usando la cámara. Ciérrala y vuelve a intentar.',
  otro: `No pudimos abrir la cámara. ${ESCRIBE}`,
};

/** Montada siempre, aunque vacía: muchos lectores de pantalla no anuncian una región que nace con su texto. */
function MotivoCamara({ motivo }: { motivo: MotivoSinCamara | null }) {
  return (
    <p className={`${c.ayuda} ${c.motivo}`} role="status">
      {motivo && SIN_CAMARA[motivo]}
    </p>
  );
}

/** Escáner opcional: sólo existe si el navegador trae `BarcodeDetector`; la cámara se apaga al cerrar y al ocultarse la página. */
function Escaner({ alLeer, alFallar }: { alLeer: (codigo: string) => void; alFallar: (motivo: MotivoSinCamara | null) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const lectura = useRef<Lectura | null>(null);
  const [encendida, setEncendida] = useState(false);
  const alLeerRef = useRef(alLeer);
  alLeerRef.current = alLeer;

  const apagar = () => {
    lectura.current?.detener();
    lectura.current = null;
    setEncendida(false);
  };
  useEffect(() => {
    const alOcultar = () => {
      if (document.visibilityState === 'hidden') apagar();
    };
    document.addEventListener('visibilitychange', alOcultar);
    return () => {
      document.removeEventListener('visibilitychange', alOcultar);
      lectura.current?.detener();
      lectura.current = null;
    };
  }, []);

  function encender() {
    // Un segundo toque no abre un segundo flujo; el control se guarda antes de cualquier espera.
    if (lectura.current || !video.current) return;
    alFallar(null);
    setEncendida(true);
    lectura.current = iniciarLectura(
      video.current,
      (codigo) => {
        lectura.current = null;
        setEncendida(false);
        alLeerRef.current(codigo);
      },
      (motivo) => {
        lectura.current = null;
        setEncendida(false);
        alFallar(motivo);
      },
    );
  }

  return (
    <div className={c.escaner}>
      <video ref={video} className={c.video} muted playsInline hidden={!encendida} aria-label="Cámara para leer el código QR" />
      {encendida ? (
        <Boton variante="fantasma" ancho onClick={apagar}>
          Apagar la cámara
        </Boton>
      ) : (
        <Boton variante="secundario" ancho onClick={encender}>
          Escanear el QR con la cámara
        </Boton>
      )}
    </div>
  );
}

/** Aprobar un aparato (AC-41.2): el código que muestra y el nombre que le pone el dueño. */
export function HojaAprobar({
  alAprobar,
  alCerrar,
}: {
  alAprobar: (datos: { codigo: string; nombre: string }) => Promise<unknown>;
  alCerrar: () => void;
}) {
  const [codigo, setCodigo] = useState('');
  const [nombre, setNombre] = useState('');
  const [errorCodigo, setErrorCodigo] = useState<string | null>(null);
  const [errorNombre, setErrorNombre] = useState<string | null>(null);
  const [errorEnvio, setErrorEnvio] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const enCurso = useRef(false);
  const [motivo, setMotivo] = useState<MotivoSinCamara | null>(null);
  // Se pone después de montar para que la región ya esté cuando llega el texto.
  useEffect(() => {
    if (!hayLectorQr()) setMotivo('sin-lector');
  }, []);

  async function enviar(evento: FormEvent) {
    evento.preventDefault();
    if (enCurso.current) return;
    const limpioCodigo = codigo.trim();
    const limpioNombre = nombre.trim();
    const malCodigo = limpioCodigo ? null : 'Escribe el código que ves en el aparato.';
    const malNombre = !limpioNombre
      ? 'Ponle un nombre para reconocerlo, por ejemplo «Tablet de la barra».'
      : largoEnPuntos(limpioNombre) > TOPES_APARATOS.nombre
        ? errorNombreLargo
        : null;
    setErrorCodigo(malCodigo);
    setErrorNombre(malNombre);
    setErrorEnvio(null);
    if (malCodigo || malNombre) return;
    enCurso.current = true;
    setEnviando(true);
    try {
      await alAprobar({ codigo: limpioCodigo, nombre: limpioNombre });
      alCerrar();
    } catch (e) {
      if (e instanceof ErrorApi && e.estado === 409 && e.codigo === 'CODIGO_NO_VALIDO') {
        setErrorCodigo(e.message);
      } else if (errorDeCampo(e, 'nombre')) {
        setErrorNombre(errorDeCampo(e, 'nombre'));
      } else if (errorDeCampo(e, 'codigo')) {
        setErrorCodigo(errorDeCampo(e, 'codigo'));
      } else {
        // Incluye el tope de 20 aparatos (`DEMASIADOS_APARATOS`): el mensaje es del servidor.
        setErrorEnvio(mensajeDe(e, 'No pudimos autorizar el aparato. Inténtalo de nuevo.'));
      }
    } finally {
      enCurso.current = false;
      setEnviando(false);
    }
  }

  return (
    <HojaInferior abierta onCerrar={alCerrar} titulo="Autorizar un aparato" descripcion="Escribe el código que muestra la pantalla del aparato y ponle un nombre.">
      <form className={c.formulario} onSubmit={(e) => void enviar(e)} noValidate>
        <p className={c.seguridad}>{AVISO_DE_SEGURIDAD}</p>
        <Campo
          etiqueta="Código del aparato"
          value={codigo}
          onChange={(ev) => setCodigo(ev.target.value)}
          autoComplete="off"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          placeholder="K7QM-3XRA"
          error={errorCodigo}
        />
        {hayLectorQr() && (
          <Escaner
            alLeer={(leido) => {
              setCodigo(leido);
              setErrorCodigo(null);
            }}
            alFallar={setMotivo}
          />
        )}
        <MotivoCamara motivo={motivo} />
        <Campo
          etiqueta="Nombre del aparato"
          value={nombre}
          onChange={(ev) => setNombre(ev.target.value)}
          autoComplete="off"
          error={errorNombre}
        />
        {errorEnvio && (
          <p className={c.error} role="alert">
            {errorEnvio}
          </p>
        )}
        <div className={c.accionesHoja}>
          <Boton type="submit" ancho cargando={enviando}>
            Autorizar aparato
          </Boton>
          <Boton variante="fantasma" ancho onClick={alCerrar} disabled={enviando}>
            Cancelar
          </Boton>
        </div>
      </form>
    </HojaInferior>
  );
}

export function HojaRenombrarAparato({
  aparato,
  alGuardar,
  alCerrar,
}: {
  aparato: Aparato;
  alGuardar: (nombre: string) => Promise<unknown>;
  alCerrar: () => void;
}) {
  const [nombre, setNombre] = useState(aparato.nombre);
  const [errorNombre, setErrorNombre] = useState<string | null>(null);
  const [errorEnvio, setErrorEnvio] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const limpio = nombre.trim();
  const hayCambio = limpio !== '' && limpio !== aparato.nombre;

  async function enviar(evento: FormEvent) {
    evento.preventDefault();
    if (!limpio || largoEnPuntos(limpio) > TOPES_APARATOS.nombre) {
      setErrorNombre(limpio ? errorNombreLargo : 'Escribe el nombre del aparato.');
      return;
    }
    if (!hayCambio) return;
    setErrorNombre(null);
    setErrorEnvio(null);
    setEnviando(true);
    try {
      await alGuardar(limpio);
      alCerrar();
    } catch (e) {
      setErrorEnvio(mensajeDe(e, 'No pudimos guardar el nombre. Inténtalo de nuevo.'));
    } finally {
      setEnviando(false);
    }
  }

  return (
    <HojaInferior abierta onCerrar={alCerrar} titulo={`Renombrar «${aparato.nombre}»`}>
      <form className={c.formulario} onSubmit={(e) => void enviar(e)} noValidate>
        <Campo etiqueta="Nombre del aparato" value={nombre} onChange={(ev) => setNombre(ev.target.value)} autoComplete="off" error={errorNombre} />
        {errorEnvio && (
          <p className={c.error} role="alert">
            {errorEnvio}
          </p>
        )}
        <div className={c.accionesHoja}>
          <Boton type="submit" ancho cargando={enviando} disabled={!hayCambio}>
            Guardar nombre
          </Boton>
          <Boton variante="fantasma" ancho onClick={alCerrar} disabled={enviando}>
            Cancelar
          </Boton>
        </div>
      </form>
    </HojaInferior>
  );
}

export function HojaBajaAparato({
  aparato,
  alConfirmar,
  alCerrar,
}: {
  aparato: Aparato;
  alConfirmar: () => void;
  alCerrar: () => void;
}) {
  return (
    <HojaInferior
      abierta
      onCerrar={alCerrar}
      titulo={`¿Dar de baja «${aparato.nombre}»?`}
      descripcion="El aparato sale en su siguiente petición. Quien tenga un turno abierto ahí tendrá que entrar desde otro aparato. Para volver a usarlo habrá que autorizarlo de nuevo con un código."
    >
      <div className={c.accionesHoja}>
        <Boton ancho onClick={alConfirmar}>
          Dar de baja
        </Boton>
        <Boton variante="fantasma" ancho onClick={alCerrar}>
          Mejor no
        </Boton>
      </div>
    </HojaInferior>
  );
}

export function HojaDescartarCodigos({
  pendientes,
  alConfirmar,
  alCerrar,
}: {
  pendientes: number;
  alConfirmar: () => Promise<unknown>;
  alCerrar: () => void;
}) {
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function confirmar() {
    setEnviando(true);
    setError(null);
    try {
      await alConfirmar();
      alCerrar();
    } catch (e) {
      setError(mensajeDe(e, 'No pudimos descartar los códigos. Inténtalo de nuevo.'));
    } finally {
      setEnviando(false);
    }
  }
  return (
    <HojaInferior
      abierta
      onCerrar={alCerrar}
      titulo="¿Descartar los códigos pendientes?"
      descripcion={`${pendientes === 1 ? 'Hay 1 código' : `Hay ${pendientes} códigos`} esperando aprobación. Los aparatos que los muestran pedirán uno nuevo; no se toca ningún aparato ya autorizado.`}
    >
      {error && (
        <p className={c.error} role="alert">
          {error}
        </p>
      )}
      <div className={c.accionesHoja}>
        <Boton ancho cargando={enviando} onClick={() => void confirmar()}>
          Descartar códigos
        </Boton>
        <Boton variante="fantasma" ancho onClick={alCerrar} disabled={enviando}>
          Mejor no
        </Boton>
      </div>
    </HojaInferior>
  );
}
