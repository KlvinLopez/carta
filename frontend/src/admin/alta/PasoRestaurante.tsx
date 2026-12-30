import { useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';

import { Boton } from '../../compartido/componentes';
import { ErrorApi } from '../../compartido/http';
import { Trozos } from '../../compartido/textos/TextoLegal';
import { PARA_QUE_EL_CORREO, problemaDelCorreo, problemaDelTelefono, QUIEN_LOS_VE, TOPES_AJUSTES } from '../ajustes/servicio';
import { AvisoEnDuda } from '../gestion/AvisoEnDuda';
import { errorDeCampo, largoEnPuntos } from '../gestion/mensajes';
import { useCrearUnaVez, type Aclara } from '../gestion/useCrearUnaVez';
import { useToquePegado } from '../menu/useToquePegado';
import { AvisoDelDueno } from '../textos/AvisoDelDueno';
import estilosTextos from '../textos/Textos.module.css';
import { TERMINOS_CAMBIARON, useTerminosVistos } from '../textos/useTerminosVistos';
import { useTextosAlCrear } from '../textos/useTextosAlCrear';
import c from './Alta.module.css';
import { Campo } from './Campo';
import type { ServicioAlta } from './servicio';
import { TOPES, type Restaurante } from './tipos';

function logoValido(texto: string): boolean {
  try {
    const url = new URL(texto);
    return url.protocol === 'https:' && texto.length <= 500;
  } catch {
    return false;
  }
}

interface Pedido {
  datos: Parameters<ServicioAlta['crearRestaurante']>[0];
  /** La versión de los términos que estaba en pantalla al tocar; sin ella no se acepta nada. */
  acepta?: number;
}

/**
 * Los que contesta el servidor después de buscar el intento (`operadores.dar_de_alta`). El tope no depende de lo que se pida y
 * no baja: los dados de baja también cuentan. Los términos o una dirección ocupada, sí: con otro nombre o sin aceptar, pudo pasar.
 */
const ACLARAN: Partial<Record<string, Aclara>> = {
  TOPE_DE_RESTAURANTES: 'todo',
  RESTAURANTE_YA_NO_ESTA: 'todo',
  TERMINOS_CAMBIADOS: 'lo_mismo',
  CONFLICTO: 'lo_mismo',
};

const nombreDe = (datos: unknown): string => {
  const nombre = (datos as { nombre?: unknown } | null)?.nombre;
  return typeof nombre === 'string' ? nombre : '';
};

/** Lo que se dice en el paso siguiente cuando el restaurante ya estaba y en medio pudo cambiar lo que se pedía. */
const yaSeHabiaCreado = (nombre: string) =>
  `Tu restaurante ya se había creado como «${nombre}», así que seguimos con él y no creamos otro. Si cambiaste algún dato, corrígelo en Ajustes.`;

/** La duda se quitó sin que contestaran a esta pantalla (`Opciones.alQuitarLaDuda`). */
const sinLaDuda = (porque: 'no_quedo' | 'caduco', nombre: string) =>
  porque === 'no_quedo'
    ? `«${nombre}» no se creó. Puedes intentarlo otra vez.`
    : `Pasó demasiado tiempo y ya no podemos comprobar si «${nombre}» quedó. Búscalo en tu panel antes de crear otro.`;

const SIN_LOS_DE_AHORA =
  'Los términos cambiaron y no pudimos traer los de ahora. Puedes continuar sin aceptar nada: te los pedimos después, en tu panel.';

/**
 * Paso 1 · Tu restaurante: nombre; el domicilio y el teléfono que ven sus comensales (T-4.110, AC-48.11); y, si los
 * tiene, el correo de los avisos (T-4.29) y el enlace a su logo. Sólo el nombre es obligatorio para seguir.
 *
 * Con los textos legales a la mano (T-4.117) el botón dice «Acepto y sigo», y **sólo ese botón acepta y crea**: ni Intro ni
 * «Ir» en un campo. Se manda la versión que estaba en pantalla. Sin ellos dice «Continuar» y crea sin aceptar nada, como
 * siempre: se piden después en el panel.
 *
 * Si se pierde la respuesta no se sabe si quedó, y se dice así: se repite lo mismo hasta saberlo, sin crear dos (T-4.134).
 */
export default function PasoRestaurante({
  servicio,
  alCrear,
}: {
  servicio: ServicioAlta;
  /** `aviso`: lo que hay que decirle ya en el paso siguiente. */
  alCrear: (restaurante: Restaurante, aviso: string | null) => void;
}) {
  const alta = useCrearUnaVez<Pedido, Restaurante>({
    lugar: 'restaurante',
    async mandar({ datos, acepta }, unaVez, signal) {
      const creado = await servicio.crearRestaurante(datos, signal, acepta, unaVez);
      if (typeof creado?.id !== 'string') throw new ErrorApi(200, 'RESPUESTA_INVALIDA', 'La respuesta llegó incompleta.');
      return creado;
    },
    recordar: ({ datos }) => ({ nombre: datos.nombre }),
    recuperar: () => null, // el domicilio, el teléfono y el correo no se guardan
    aclara: (error) => ACLARAN[error.codigo] ?? 'nada',
    ids: (creado) => [creado.id],
    releer: async ([id], signal) => (id ? servicio.consultarRestaurante(id, signal) : null),
    alCrear: (creado, { repetida, otro, cambio }) => alCrear(creado, cambio || (repetida && otro) ? yaSeHabiaCreado(creado.nombre) : null),
    alNegar,
    alQuitarLaDuda(porque, datos) {
      setErrorEnvio(sinLaDuda(porque, nombreDe(datos)));
      return true;
    },
  });
  const { enviando, duda } = alta;
  const [nombre, setNombre] = useState(() => nombreDe(duda?.datos));
  const [domicilio, setDomicilio] = useState('');
  const [telefono, setTelefono] = useState('');
  const [correo, setCorreo] = useState('');
  const [logo, setLogo] = useState('');
  const [errorNombre, setErrorNombre] = useState<string | null>(null);
  const [errorDomicilio, setErrorDomicilio] = useState<string | null>(null);
  const [errorTelefono, setErrorTelefono] = useState<string | null>(null);
  const [errorCorreo, setErrorCorreo] = useState<string | null>(null);
  const [errorLogo, setErrorLogo] = useState<string | null>(null);
  const [errorEnvio, setErrorEnvio] = useState<string | null>(null);
  const { textos, traerLosDeAhora } = useTextosAlCrear(enviando);
  // Leyó los de antes y volvió a cargar la pantalla: la frase es la misma.
  const { cambiaron, alTocar } = useTerminosVistos(textos?.version ?? null);
  const aviso = errorEnvio ?? (cambiaron ? TERMINOS_CAMBIARON : null);
  const pegado = useToquePegado(textos ? `terminos/${textos.version}` : 'continuar');

  // La frase entra encima del botón: si ya se veía, se queda donde estaba. Durante el render la página es la de antes.
  const refBoton = useRef<HTMLDivElement>(null);
  const antes = refBoton.current?.getBoundingClientRect();
  useLayoutEffect(() => {
    if (!antes || antes.bottom <= 0 || antes.top >= window.innerHeight) return;
    const movido = refBoton.current!.getBoundingClientRect().top - antes.top;
    if (movido !== 0) window.scrollBy(0, movido);
  }, [textos]);

  /** Lo que acaba de aparecer o de cambiar no atiende un toque pegado: nadie lo ha leído. */
  function frenarToquePegado(evento: MouseEvent) {
    if (!pegado()) return;
    evento.preventDefault();
    evento.stopPropagation();
  }

  /** Lo que dice el formulario ahora. */
  const datos = {
    nombre: nombre.trim(),
    direccion: domicilio.trim() || undefined,
    telefono: telefono.trim() || undefined,
    email: correo.trim() || undefined,
    logo_url: logo.trim() || undefined,
  };

  /** `acepta`, la versión de los términos que estaba en pantalla al tocar; sin ella no se acepta nada. */
  function crear(acepta?: number) {
    if (enviando) return;
    const { nombre, direccion = '', telefono = '', logo_url } = datos;
    const malNombre = nombre ? null : 'Escribe el nombre de tu restaurante.';
    const malDomicilio =
      largoEnPuntos(direccion) > TOPES_AJUSTES.direccion ? `Admite hasta ${TOPES_AJUSTES.direccion} caracteres.` : null;
    const malTelefono =
      largoEnPuntos(telefono) > TOPES_AJUSTES.telefono
        ? `Admite hasta ${TOPES_AJUSTES.telefono} caracteres.`
        : problemaDelTelefono(telefono);
    const malCorreo = problemaDelCorreo(correo);
    const malLogo = logo_url && !logoValido(logo_url) ? 'Pega un enlace que empiece con https://' : null;
    setErrorNombre(malNombre);
    setErrorDomicilio(malDomicilio);
    setErrorTelefono(malTelefono);
    setErrorCorreo(malCorreo);
    setErrorLogo(malLogo);
    setErrorEnvio(null);
    if (malNombre || malDomicilio || malTelefono || malCorreo || malLogo) return;
    void alta.crear({ datos, acepta });
  }

  /** El servidor dijo que no. */
  async function alNegar(e: ErrorApi) {
    if (e.codigo === 'TERMINOS_CAMBIADOS') {
      // No se creó ni se aceptó nada. Con los de ahora en pantalla hace falta otro toque.
      const hay = await traerLosDeAhora(e.detalles['vigente']);
      setErrorEnvio(hay ? e.message : SIN_LOS_DE_AHORA);
      return;
    }
    setErrorNombre(errorDeCampo(e, 'nombre') ?? null);
    setErrorDomicilio(errorDeCampo(e, 'direccion') ?? null);
    setErrorTelefono(errorDeCampo(e, 'telefono') ?? null);
    // Quien dio de baja uno no lo ve en su lista y no sabe que sigue contando (T-4.48).
    setErrorEnvio(e.codigo === 'TOPE_DE_RESTAURANTES' ? `${e.message} Los dados de baja también cuentan.` : e.message);
  }

  function alEnviar(evento: FormEvent) {
    evento.preventDefault();
    if (!textos) crear();
  }

  const boton = textos ? 'Acepto y sigo' : 'Continuar';
  const elMismo = duda?.pedido != null && JSON.stringify(duda.pedido.datos) === JSON.stringify(datos);

  return (
    // Quien corrige algo ya no quiere que salga solo lo de antes.
    <form className={c.paso} onSubmit={alEnviar} onChange={alta.pausar} noValidate>
      <header className={c.encabezadoPaso}>
        <h2 className={c.tituloPaso}>¿Cómo se llama tu restaurante?</h2>
        <p className={c.textoPaso}>Así lo verán tus comensales en el menú.</p>
      </header>
      <Campo
        etiqueta="Nombre del restaurante"
        value={nombre}
        onChange={(e) => setNombre(e.target.value)}
        maxLength={TOPES.nombreRestaurante}
        autoComplete="organization"
        autoFocus
        error={errorNombre}
      />
      <Campo
        etiqueta="Domicilio"
        value={domicilio}
        onChange={(e) => setDomicilio(e.target.value)}
        autoComplete="street-address"
        error={errorDomicilio}
        ayuda={QUIEN_LOS_VE}
      />
      <Campo
        etiqueta="Teléfono"
        type="tel"
        inputMode="tel"
        value={telefono}
        onChange={(e) => setTelefono(e.target.value)}
        autoComplete="tel"
        error={errorTelefono}
        ayuda={QUIEN_LOS_VE}
      />
      <Campo
        etiqueta="Correo (opcional)"
        type="email"
        inputMode="email"
        value={correo}
        onChange={(e) => setCorreo(e.target.value)}
        autoComplete="email"
        error={errorCorreo}
        ayuda={`${PARA_QUE_EL_CORREO} Sin correo no hay respaldo si tu teléfono está apagado; lo puedes poner después en Ajustes. Si no es el correo con el que entras, te mandamos uno para confirmarlo.`}
      />
      <Campo
        etiqueta="Enlace a tu logo (opcional)"
        type="url"
        inputMode="url"
        value={logo}
        onChange={(e) => setLogo(e.target.value)}
        placeholder="https://"
        autoComplete="off"
        error={errorLogo}
        ayuda="Si aún no lo tienes a la mano, lo puedes poner después en Ajustes."
      />
      {aviso && (
        <p className={c.mensajeError} role="alert">
          {aviso}
        </p>
      )}
      {duda && (
        <AvisoEnDuda enCamino={alta.enCamino} alComprobar={elMismo ? alta.comprobar : undefined}>
          {elMismo && duda.sola
            ? 'No nos llegó la respuesta y no sabemos si tu restaurante quedó creado. Lo seguimos comprobando; no se crea otro.'
            : `Pediste crear «${nombreDe(duda.datos)}» y no sabemos si quedó. ${
                elMismo ? 'Revisa tu conexión y toca «Comprobar»' : `Al tocar «${boton}» lo comprobamos`
              }: si ya existe, seguimos con él y no se crea otro.`}
        </AvisoEnDuda>
      )}
      <div className={textos ? estilosTextos.alCrear : undefined} onClickCapture={frenarToquePegado}>
        {textos && (
          <p className={estilosTextos.junto}>
            <Trozos trozos={textos.acepto} />
          </p>
        )}
        <div ref={refBoton} className={c.acciones}>
          <Boton
            type={textos ? 'button' : 'submit'}
            ancho
            cargando={enviando}
            onClick={
              textos
                ? () => {
                    alTocar(textos.version);
                    crear(textos.version);
                  }
                : undefined
            }
          >
            {boton}
          </Boton>
        </div>
      </div>
      {textos && <AvisoDelDueno textos={textos} />}
    </form>
  );
}
