import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { crearServicioAvisos } from '../../avisos/servicio';
import { Boton } from '../../compartido/componentes';
import { estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import { useSesion } from '../acceso/Sesion';
import { useRestauranteActivo, type Restaurante } from '../armazon/RestauranteActivo';
import { Campo } from '../alta/Campo';
import { crearServicioAvisoEquipo, useAvisoDelEquipo, type ServicioAvisoEquipo } from '../personal/servicioAviso';
import { AvisosDeAjustes } from './Avisos';
import { CopiarEnlace } from '../gestion/CopiarEnlace';
import c from '../gestion/Gestion.module.css';
import { EstadoDelCorreo } from './EstadoDelCorreo';
import { EditorHorario } from './Horario';
import { LimiteGestion } from '../gestion/LimiteGestion';
import { SeccionBaja } from './SeccionBaja';
import { EditorSinMovimiento } from './SinMovimiento';
import { TerminosAceptados } from './TerminosAceptados';
import { useCorreo } from './useCorreo';
import { VarianteEntrada } from './VarianteEntrada';
import { errorDeCampo, largoEnPuntos, mensajeDe } from '../gestion/mensajes';
import { useFocoAlGuardar, useGuardadoConDuda } from '../gestion/useGuardadoConDuda';
import type { ErrorApi } from '../../compartido/http';
import { CAMPOS, cambiosDe, datosDe, escritoDe, valores, yaQuedoDatos, type Campos, type Valores } from './restauranteDatos';
import {
  crearServicioAjustes,
  esUrlHttps,
  PARA_QUE_EL_CORREO,
  problemaDelCorreo,
  problemaDelTelefono,
  QUIEN_LOS_VE,
  TOPES_AJUSTES,
  type CambiosRestaurante,
  type Correo,
  type ServicioAjustes,
} from './servicio';

export { cambiosDe };

type Errores = Partial<Record<Campos, string>>;
const SOLO_EL_DUENO = 'Sólo el dueño puede cambiarlo.';
/** Con los textos publicados, el equipo lee los dos en su aviso de privacidad (T-4.115). */
const LO_LEE_TU_EQUIPO = 'Tu equipo lo lee en su aviso de privacidad.';
const AVISO_INCOMPLETO = 'Sin él, el aviso de privacidad de tu equipo está incompleto.';

/**
 * Un correo guardado antes de T-4.29 puede no ser una dirección: así no le llega ningún aviso, pero no es motivo para
 * no dejar guardar el teléfono. El campo lo dice y no bloquea; sólo se valida (y se manda) si la persona lo cambia.
 */
const sinCambiarElCorreo = (original: Restaurante, v: Valores) => v.email.trim() === (original.email ?? '').trim();
const avisoDelCorreoGuardado = (original: Restaurante, v: Valores) =>
  sinCambiarElCorreo(original, v) && problemaDelCorreo(v.email)
    ? 'Por este correo no llega ningún aviso. Escribe uno solo, como hola@tu-restaurante.com, o déjalo vacío.'
    : null;

/** Lo mismo con un teléfono guardado antes de T-4.110 que no se puede marcar: se avisa y no bloquea. */
const sinCambiarElTelefono = (original: Restaurante, v: Valores) => v.telefono.trim() === (original.telefono ?? '').trim();
const avisoDelTelefonoGuardado = (original: Restaurante, v: Valores) =>
  sinCambiarElTelefono(original, v) && problemaDelTelefono(v.telefono)
    ? 'Tus comensales lo leen, pero no pueden tocarlo para llamar. Escribe sólo el número, como 55 1234 5678.'
    : null;

/** Sin domicilio o sin teléfono el pie del menú queda a medias: se dice cuál falta y por qué (AC-48.12). */
function loQueFalta(guardado: Restaurante): string | null {
  const domicilio = !guardado.direccion?.trim();
  const telefono = !guardado.telefono?.trim();
  if (domicilio && telefono) return 'Faltan tu domicilio y tu teléfono: sin ellos, tus comensales no ven al pie del menú dónde estás ni cómo llamarte.';
  if (domicilio) return 'Falta tu domicilio: sin él, tus comensales no ven al pie del menú dónde estás.';
  if (telefono) return 'Falta tu teléfono: sin él, tus comensales no ven al pie del menú cómo llamarte.';
  return null;
}

/** Qué es el correo debajo de su campo: con el correo apagado no se promete respaldo (B31). */
const ayudaDelCorreo = (puedeMandar: boolean | undefined) =>
  puedeMandar === false
    ? `${PARA_QUE_EL_CORREO} Por ahora no mandamos correos.`
    : `${PARA_QUE_EL_CORREO} Sin correo no hay respaldo si tu teléfono está apagado.`;

/** Valida en el cliente con las mismas reglas que el servidor para que un 422 sea raro, no la regla. */
function validar(original: Restaurante, v: Valores): Errores {
  const errores: Errores = {};
  if (!v.nombre.trim()) errores.nombre = 'Escribe el nombre de tu restaurante.';
  // Puntos de código, como `max_length` del servidor (el `maxLength` del DOM cuenta unidades UTF-16).
  const topes: [Campos, number][] = [
    ['nombre', TOPES_AJUSTES.nombre],
    ['direccion', TOPES_AJUSTES.direccion],
    ['telefono', TOPES_AJUSTES.telefono],
    ['logo_url', TOPES_AJUSTES.logo],
  ];
  for (const [campo, tope] of topes) {
    if (largoEnPuntos(v[campo].trim()) > tope) errores[campo] = `Admite hasta ${tope} caracteres.`;
  }
  const malCorreo = sinCambiarElCorreo(original, v) ? null : problemaDelCorreo(v.email);
  if (malCorreo) errores.email = malCorreo;
  const malTelefono = sinCambiarElTelefono(original, v) ? null : problemaDelTelefono(v.telefono);
  if (malTelefono && !errores.telefono) errores.telefono = malTelefono;
  if (!errores.logo_url && v.logo_url.trim() && !esUrlHttps(v.logo_url.trim())) {
    errores.logo_url = 'El enlace del logo debe empezar con https:// y no llevar usuario ni contraseña.';
  }
  return errores;
}

/**
 * Enlaces públicos. Ninguna URL de mesa es pública: el código de la mesa es su credencial (quien lo tiene
 * entra a su sesión y pide sin estar en el restaurante) y muere al regenerarla. Por eso aquí sólo está la
 * entrada del personal.
 */
function Enlaces({ restaurante }: { restaurante: Restaurante }) {
  return (
    <section className={c.seccion} aria-labelledby="titulo-enlaces">
      <h2 id="titulo-enlaces" className={c.subtitulo}>
        Enlaces públicos
      </h2>
      <p className={c.ayuda}>
        Tus comensales abren el menú con el QR de cada mesa: descarga el PDF listo para imprimir en la sección Mesas.
      </p>
      <Link to="/admin/mesas" className={c.enlaceTocable}>
        Ir a Mesas
      </Link>
      {/* El enlace es del servidor: el panel vive en otra dirección que la carta (AC-43.9). Una API de antes no lo manda. */}
      {restaurante.enlace_personal && (
        <ul className={c.enlaces}>
          <CopiarEnlace etiqueta="Entrada del personal" url={restaurante.enlace_personal} />
        </ul>
      )}
    </section>
  );
}

export function PantallaAjustesConServicio({
  servicio,
  restaurante,
  alGuardar,
  pie,
  soloDueno,
  avisos,
  avisoEquipo,
}: {
  servicio: ServicioAjustes;
  /** Obligatorio, para que la pantalla de verdad no lo pierda sin que nadie lo note. `null`: no se dice nada del aviso. */
  avisoEquipo: ServicioAvisoEquipo | null;
  restaurante: Restaurante;
  alGuardar: (nuevo: Restaurante) => void;
  /** Lo que va al final de la pantalla (la cuenta y «Salir»). */
  pie?: ReactNode;
  /** Después de todo, y sólo si el servidor dijo que quien mira es el dueño (la baja, AC-44.2). */
  soloDueno?: ReactNode;
  /** Ajustes → Avisos (Spec 007), que depende de cómo está el correo y de si mira el dueño. */
  avisos?: (correo: Correo | null, esDueno: boolean) => ReactNode;
}) {
  const rid = restaurante.id;
  const g = useGuardadoConDuda<Restaurante, CambiosRestaurante>({
    rid,
    seccion: 'datos',
    boton: 'Guardar cambios',
    restaurante,
    alGuardar,
    leer: (signal) => servicio.leer(rid, signal),
    mandar: (cuerpo, signal) => servicio.cambiar(rid, cuerpo, signal),
    deLaSeccion: datosDe,
    yaQuedo: yaQuedoDatos,
    alQuedar: () => setEscrito({}),
  });
  const foco = useFocoAlGuardar<HTMLFormElement>(g.listo, g.ocupado);
  // Sólo lo que se escribió aquí: lo guardado puede cambiar debajo (otra persona) y guardar no lo debe regresar.
  const [escrito, setEscrito] = useState<Partial<Valores>>(() => escritoDe(g.duda));
  const correo = useCorreo(servicio, restaurante, alGuardar);
  // Con lo guardado, no con lo escrito: el equipo lee lo que ya quedó.
  const delEquipo = useAvisoDelEquipo(avisoEquipo ?? undefined, rid, `${restaurante.direccion ?? ''}\n${restaurante.email ?? ''}`);
  const conEquipo = (ayuda: string) => (delEquipo?.publicados ? `${ayuda} ${LO_LEE_TU_EQUIPO}` : ayuda);
  const falta = delEquipo?.publicados ? delEquipo.falta : [];
  // A quien no es el dueño, lo que haya escrito en el correo antes de saberlo no le cuenta (AC-45.6).
  const v = { ...valores(restaurante), ...escrito, ...(correo.soloVer && { email: restaurante.email ?? '' }) };
  const [errores, setErrores] = useState<Errores>({});
  // Se recuerda la última respuesta: mientras se relee el correo, la hoja de la baja abierta no se desmonta.
  const [esDueno, setEsDueno] = useState(false);
  if (correo.visto && correo.visto.puede_cambiarlo !== esDueno) setEsDueno(correo.visto.puede_cambiarlo);
  // Tampoco se le vuelve a mandar un correo en duda: el servidor le negaría todo el guardado.
  useEffect(() => {
    if (correo.soloVer && !g.ocupado && g.duda && 'email' in g.duda) {
      g.corregirDuda(({ email: _suyo, ...resto }) => (Object.keys(resto).length > 0 ? resto : undefined));
    }
  });

  const cambios = cambiosDe(restaurante, v, g.duda);
  const hayCambios = Object.keys(cambios).length > 0;
  const poner = (campo: Campos) => (ev: { target: { value: string } }) => {
    const texto = ev.target.value;
    // Con el campo en duda, volver a lo de antes también es un cambio que hay que mandar.
    const igual = texto === valores(restaurante)[campo] && !(g.duda && campo in g.duda);
    setEscrito(({ [campo]: _anterior, ...otros }) => (igual ? otros : { ...otros, [campo]: texto }));
    g.tocar();
  };

  async function rechazado(error: ErrorApi) {
    const deServidor: Errores = {};
    for (const campo of CAMPOS) {
      const m = errorDeCampo(error, campo);
      if (m) deServidor[campo] = m;
    }
    // Con el correo entre los cambios, a quien no es el dueño el servidor le niega todo el guardado (AC-45.6).
    const negado = error.estado === 404 && 'email' in cambios && (await correo.releer())?.puede_cambiarlo === false;
    if (Object.keys(deServidor).length > 0) {
      setErrores(deServidor);
      return null;
    }
    if (negado) return 'No guardamos nada: el correo sólo lo cambia el dueño. Guarda otra vez lo demás.';
    return mensajeDe(error, 'No pudimos guardar tus cambios. Inténtalo de nuevo.');
  }

  function guardar(evento: FormEvent) {
    evento.preventDefault();
    if (g.enCamino()) return;
    const malos = validar(restaurante, v);
    setErrores(malos);
    if (Object.keys(malos).length > 0 || !hayCambios) return g.soltarAviso();
    foco.esperar();
    g.enviar(() => g.mandar(cambios, rechazado));
  }

  return (
    <div className={c.pantalla}>
      <header className={e.encabezado}>
        <p className={e.sobretitulo}>{restaurante.nombre}</p>
        <h1 className={e.titulo}>Ajustes</h1>
      </header>

      <form ref={foco.seccion} className={c.seccion} onSubmit={guardar} noValidate aria-labelledby="titulo-datos">
        <h2 id="titulo-datos" className={c.subtitulo}>
          Tu restaurante
        </h2>
        {loQueFalta(restaurante) && <p className={c.ayuda}>{loQueFalta(restaurante)}</p>}
        <Campo etiqueta="Nombre" value={v.nombre} readOnly={g.ocupado} onChange={poner('nombre')} error={errores.nombre} autoComplete="organization" />
        <Campo etiqueta="Domicilio" value={v.direccion} readOnly={g.ocupado} onChange={poner('direccion')} error={errores.direccion} autoComplete="street-address" ayuda={conEquipo(QUIEN_LOS_VE)} />
        {falta.includes('domicilio') && <p className={c.ayuda}>Falta tu domicilio. {AVISO_INCOMPLETO}</p>}
        <Campo
          etiqueta="Teléfono"
          type="tel"
          inputMode="tel"
          value={v.telefono}
          readOnly={g.ocupado}
          onChange={poner('telefono')}
          error={errores.telefono ?? avisoDelTelefonoGuardado(restaurante, v)}
          autoComplete="tel"
          ayuda={QUIEN_LOS_VE}
        />
        <Campo
          etiqueta="Correo"
          type="email"
          inputMode="email"
          value={v.email}
          readOnly={correo.soloVer || g.ocupado}
          onChange={poner('email')}
          error={correo.soloVer ? null : (errores.email ?? avisoDelCorreoGuardado(restaurante, v))}
          autoComplete="email"
          ayuda={conEquipo(correo.soloVer ? SOLO_EL_DUENO : ayudaDelCorreo(correo.visto?.puede_mandar))}
        />
        {/* A quien no lo puede cambiar no se le pide que lo escriba; mientras no se sabe quién mira, nada. */}
        {falta.includes('correo') && (correo.soloVer || correo.visto) && (
          <p className={c.ayuda}>
            {correo.soloVer ? 'Falta el correo del restaurante: lo escribe el dueño.' : 'Falta tu correo.'} {AVISO_INCOMPLETO}
          </p>
        )}
        {/* Con el correo en duda lo guardado puede ser otro: de ése no se dice «comprobado». */}
        <EstadoDelCorreo control={correo} callado={v.email.trim() !== (restaurante.email ?? '').trim() || (!!g.duda && 'email' in g.duda)} />
        <Campo
          etiqueta="Logo (enlace https)"
          type="url"
          inputMode="url"
          value={v.logo_url}
          readOnly={g.ocupado}
          onChange={poner('logo_url')}
          error={errores.logo_url}
          ayuda="Pega el enlace de una imagen que ya esté en internet. Subir el archivo llegará más adelante."
          autoComplete="off"
        />
        {g.aviso && (
          <p className={c.error} role="alert">
            {g.aviso}
          </p>
        )}
        {g.listo && (
          <p ref={foco.mensaje} tabIndex={-1} className={c.exito} role="status">
            Cambios guardados.
          </p>
        )}
        <Boton type="submit" ancho conservarFoco cargando={g.ocupado} disabled={!hayCambios && !g.ocupado}>
          Guardar cambios
        </Boton>
      </form>

      {avisos?.(correo.visto, esDueno)}

      <EditorHorario servicio={servicio} restaurante={restaurante} alGuardar={alGuardar} />

      <VarianteEntrada servicio={servicio} restaurante={restaurante} alGuardar={alGuardar} />

      <EditorSinMovimiento servicio={servicio} restaurante={restaurante} alGuardar={alGuardar} />

      <Enlaces restaurante={restaurante} />

      <TerminosAceptados restaurante={restaurante} />

      {pie}

      {esDueno && soloDueno}
    </div>
  );
}

/** «Tu cuenta»: con qué correo entraste y cómo salir (T-1.10). */
function Cuenta() {
  const { estado, salir, saliendo } = useSesion();
  const correo = estado.tipo === 'con-sesion' ? estado.usuario.correo : null;
  return (
    <section className={c.seccion} aria-label="Tu cuenta">
      {correo && <p className={e.texto}>Entraste como {correo}.</p>}
      <Boton variante="secundario" ancho conservarFoco cargando={saliendo} onClick={() => void salir()}>
        Salir
      </Boton>
    </section>
  );
}

/** Pantalla Ajustes del panel (`/admin/ajustes`). */
export default function PantallaAjustes() {
  const { api, estado } = useSesion();
  const { activo, reemplazar } = useRestauranteActivo();
  const servicio = useMemo(() => crearServicioAjustes(api), [api]);
  const avisos = useMemo(() => crearServicioAvisos(api), [api]);
  const avisoEquipo = useMemo(() => crearServicioAvisoEquipo(api), [api]);
  if (!activo || estado.tipo !== 'con-sesion') return null;
  const cuenta = estado.usuario.correo ?? '';
  return (
    <LimiteGestion key={activo.id} nombre="tus ajustes">
      <PantallaAjustesConServicio
        servicio={servicio}
        avisoEquipo={avisoEquipo}
        restaurante={activo}
        alGuardar={reemplazar}
        pie={<Cuenta />}
        soloDueno={<SeccionBaja restaurante={activo} />}
        avisos={(correo, esDueno) => <AvisosDeAjustes servicio={avisos} restaurante={activo} correo={correo} esDueno={esDueno} cuenta={cuenta} />}
      />
    </LimiteGestion>
  );
}
