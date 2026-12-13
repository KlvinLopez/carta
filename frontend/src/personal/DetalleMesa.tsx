import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';

import { Avatar, Boton, Chip, HojaInferior, Tarjeta } from '../compartido/componentes';
import { ErrorApi } from '../compartido/http';
import { Cargando } from '../compartido/pantalla/Cargando';
import { ETIQUETA_ESTADO, estadoVisual, estatusDe, hayRecordatorio, minutosDesde, textoMinutos } from './estado';
import { Confirmar } from './Confirmar';
import estilos from './Personal.module.css';
import type { ComandaOp, LlamadaOp, MesaDetalleOp, MiembroOp, Permiso, ServicioOp } from './servicio';
import { TarjetaComensal, nombreDe } from './TarjetaComensal';
import { clasificarFallo, dinero, pesos } from './textos';
import type { Piso } from './usePiso';

interface Props {
  servicio: ServicioOp;
  piso: Piso;
  ahora: number;
  alNoAutorizado: () => void;
}

type Vista = { fase: 'cargando' } | { fase: 'lista'; detalle: MesaDetalleOp } | { fase: 'no_existe' } | { fase: 'error'; mensaje: string };

/** Lo que espera confirmación en una hoja inferior. */
type Hoja =
  | { tipo: 'validar'; miembro: MiembroOp }
  | { tipo: 'cerrar_todas' }
  | { tipo: 'limpia' }
  | { tipo: 'liberar'; conCargos: boolean }
  | { tipo: 'correcciones'; miembro: MiembroOp }
  | { tipo: 'quitar'; miembro: MiembroOp }
  | { tipo: 'perdio'; miembro: MiembroOp }
  | { tipo: 'pasar'; miembro: MiembroOp }
  | { tipo: 'cancelar'; itemId: string; nombre: string };

const ETIQUETA_COMANDA = { abierta: 'Nueva', atendida: 'En cocina', servida: 'Servida', cancelada: 'Cancelada' } as const;

/** `/staff/:slug/mesa/:mesaId`: el ciclo de la mesa, sus cuentas, las solicitudes y las correcciones. */
export function DetalleMesa({ servicio, piso, ahora, alNoAutorizado }: Props) {
  const { mesaId = '', slug = '' } = useParams<{ mesaId: string; slug: string }>();
  const navegar = useNavigate();
  const [vista, setVista] = useState<Vista>({ fase: 'cargando' });
  const [haciendo, setHaciendo] = useState<string | null>(null);
  const [fallo, setFallo] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [hoja, setHoja] = useState<Hoja | null>(null);
  const pedida = useRef(0);
  const permisos: readonly Permiso[] = piso.mesas?.yo.permisos ?? [];
  const puede = (p: Permiso) => permisos.includes(p);

  const cargar = useCallback(
    async (signal?: AbortSignal) => {
      const mio = ++pedida.current;
      try {
        const detalle = await servicio.mesa(mesaId, signal);
        if (mio === pedida.current && !signal?.aborted) setVista({ fase: 'lista', detalle });
      } catch (error) {
        if (signal?.aborted || mio !== pedida.current) return;
        if (error instanceof ErrorApi && error.estado === 401) return alNoAutorizado();
        if (error instanceof ErrorApi && error.estado === 404) return setVista({ fase: 'no_existe' });
        setVista((v) => (v.fase === 'lista' ? v : { fase: 'error', mensaje: clasificarFallo(error).texto }));
      }
    },
    [servicio, mesaId, alNoAutorizado],
  );

  // Una lectura al abrir y otra con cada lectura que aplicó el piso (por aviso del canal o por su respaldo).
  useEffect(() => {
    const control = new AbortController();
    void cargar(control.signal);
    return () => control.abort();
  }, [cargar, piso.version]);

  /**
   * Una acción de la mesa. La respuesta es la mesa ya cambiada: se pinta al instante, sin esperar al canal. Con 409 de
   * «ya está hecho» o con la sesión ya no vigente se recarga la mesa y se avisa sin asustar; los demás 409 llevan el
   * mensaje del servidor tal cual.
   */
  async function ejecutar(clave: string, hacer: () => Promise<MesaDetalleOp | ComandaOp | LlamadaOp>) {
    setHoja(null);
    setHaciendo(clave);
    setFallo(null);
    setAviso(null);
    let resultado: MesaDetalleOp | ComandaOp | LlamadaOp | null = null;
    try {
      resultado = await hacer();
    } catch (error) {
      if (error instanceof ErrorApi && error.estado === 401) return alNoAutorizado();
      const f = clasificarFallo(error);
      if (f.tipo === 'error') setFallo(f.texto);
      else setAviso(f.texto);
    } finally {
      setHaciendo(null);
    }
    if (resultado && 'mesa' in resultado) {
      setVista({ fase: 'lista', detalle: resultado });
      if (!piso.enLinea()) await piso.recargar();
      return;
    }
    if (resultado) {
      const hecho = resultado;
      setVista((v) =>
        v.fase !== 'lista'
          ? v
          : {
              fase: 'lista',
              detalle: {
                ...v.detalle,
                comandas: v.detalle.comandas.map((c) => (c.id === hecho.id && 'secuencia' in hecho ? hecho : c)),
                llamadas: v.detalle.llamadas.map((l) => (l.id === hecho.id && !('secuencia' in hecho) ? hecho : l)),
              },
            },
      );
      if (!piso.enLinea()) await piso.recargar();
      return;
    }
    await Promise.all([cargar(), piso.recargar()]);
  }

  if (vista.fase === 'cargando') return <Cargando texto="Abriendo la mesa…" />;
  const volver = (
    <Boton variante="fantasma" compacto onClick={() => navegar(`/staff/${encodeURIComponent(slug)}`)}>
      ← Mesas
    </Boton>
  );
  if (vista.fase === 'no_existe' || vista.fase === 'error') {
    return (
      <section className={estilos.seccion}>
        {volver}
        <p className={vista.fase === 'error' ? estilos.error : estilos.vacio} role="alert">
          {vista.fase === 'error' ? vista.mensaje : 'Esta mesa ya no existe.'}
        </p>
      </section>
    );
  }

  const { detalle } = vista;
  const { mesa } = detalle;
  const sesion = mesa.sesion_id;
  const estado = estadoVisual(mesa, detalle.comandas);
  const pendientes = detalle.llamadas.filter((l) => !l.atendida_en);
  const enMesa = detalle.miembros.filter((m) => m.cuenta.estado !== 'retirado');
  const estatus = piso.mesas ? estatusDe(mesa, piso.mesas.ajustes, ahora) : null;
  const recordatorio = piso.mesas ? hayRecordatorio(estatus, piso.mesas.ajustes) : false;
  const hayListos = detalle.miembros.some((m) => m.cuenta.estado === 'pidiendo' && m.orden === 'lista');
  const hayCargosSinPagar = enMesa.some((m) => m.cuenta.estado !== 'pagada' && m.cuenta.consumo_centavos > 0);
  const hayFlotante = detalle.miembros.some((m) => m.cuenta.estado === 'flotante');
  const quedanPidiendo = (excepto: string) => detalle.miembros.some((m) => m.id !== excepto && m.cuenta.estado === 'pidiendo');
  const sesionActual = (hacer: (s: string) => Promise<MesaDetalleOp>) => () => (sesion ? hacer(sesion) : Promise.resolve(detalle));

  const acciones = {
    cerrar: (m: MiembroOp) => void ejecutar(m.id, sesionActual((s) => servicio.cerrarCuenta(m.id, s))),
    reabrir: (m: MiembroOp) => void ejecutar(m.id, sesionActual((s) => servicio.reabrirCuenta(m.id, s))),
    validar: (m: MiembroOp) => setHoja({ tipo: 'validar', miembro: m }),
    correcciones: (m: MiembroOp) => setHoja({ tipo: 'correcciones', miembro: m }),
  };

  return (
    <section className={estilos.seccion} aria-label={`Mesa ${mesa.numero}`}>
      {volver}
      <div className={estilos.cabeceraFila}>
        <h2>Mesa {mesa.numero}</h2>
        <Chip tono={estado === 'lista' ? 'vino' : estado === 'en_cocina' ? 'dorado' : estado === 'cuenta_cerrada' || estado === 'pagada' ? 'exito' : 'neutro'}>
          {ETIQUETA_ESTADO[estado]}
        </Chip>
      </div>
      {estatus && (
        <span className={estilos.estatus} data-estatus={estatus.color}>
          {estatus.minutos} min sin acciones
        </span>
      )}
      {fallo && (
        <p className={estilos.error} role="alert">
          {fallo}
        </p>
      )}
      {aviso && (
        <p className={estilos.estado} role="status">
          {aviso}
        </p>
      )}
      {pendientes.map((l) => (
        <Tarjeta key={l.id} className={estilos.llamada}>
          <div>
            <strong>{l.motivo === 'mesa_por_limpiar' ? `Mesa ${mesa.numero}: alguien quiere sentarse. Márcala limpia` : 'La mesa llama'}</strong>
            <span>{textoMinutos(minutosDesde(l.creada_en, ahora))}</span>
          </div>
          {l.motivo === 'mesa_por_limpiar' && sesion && puede('mesa_limpia') && mesa.estado === 'pagada' ? (
            <Boton compacto cargando={haciendo === l.id} onClick={() => setHoja({ tipo: 'limpia' })}>
              Mesa limpia
            </Boton>
          ) : (
            <Boton compacto cargando={haciendo === l.id} onClick={() => void ejecutar(l.id, () => servicio.atenderLlamada(l.id))}>
              Atender
            </Boton>
          )}
        </Tarjeta>
      ))}
      {sesion && recordatorio && (
        <Tarjeta className={estilos.recordatorio}>
          <strong>Llevan {estatus?.minutos} min sin acciones. ¿Todo bien con la mesa?</strong>
          <Boton compacto cargando={haciendo === 'todo_bien'} onClick={() => void ejecutar('todo_bien', sesionActual((s) => servicio.todoBien(mesa.id, s)))}>
            Todo bien con la mesa
          </Boton>
        </Tarjeta>
      )}
      {detalle.solicitudes.length > 0 && (
        <section className={estilos.seccion} aria-label="Solicitudes de entrada">
          <h3>
            {detalle.solicitudes.length === 1 ? '1 solicitud' : `${detalle.solicitudes.length} solicitudes`}
          </h3>
          {detalle.solicitudes.map((x) => (
            <Tarjeta key={x.id} className={estilos.llamada}>
              <div>
                <strong>{x.alias}</strong>
                <span>quiere entrar a la mesa</span>
              </div>
              {puede('resolver_solicitud') && (
                <div className={estilos.barra}>
                  <Boton compacto cargando={haciendo === x.id} aria-label={`Aprobar a ${x.alias}`} onClick={() => void ejecutar(x.id, () => servicio.aprobar(x.id))}>
                    Aprobar
                  </Boton>
                  <Boton compacto variante="secundario" aria-label={`Rechazar a ${x.alias}`} onClick={() => void ejecutar(x.id, () => servicio.rechazar(x.id))}>
                    Rechazar
                  </Boton>
                </div>
              )}
            </Tarjeta>
          ))}
        </section>
      )}
      {sesion && (
        <div className={estilos.barra} role="group" aria-label="Acciones de la mesa">
          {hayListos && (
            <Boton compacto cargando={haciendo === 'ronda'} onClick={() => void ejecutar('ronda', sesionActual((s) => servicio.mandarRonda(mesa.id, s)))}>
              Mandar la ronda
            </Boton>
          )}
          {mesa.estado === 'abierta' && puede('cerrar_cuentas_mesa') && enMesa.length > 0 && (
            <Boton compacto variante="secundario" onClick={() => setHoja({ tipo: 'cerrar_todas' })}>
              Cerrar todas las cuentas
            </Boton>
          )}
          {mesa.estado === 'cuenta_cerrada' && puede('reabrir') && (
            <Boton compacto variante="secundario" cargando={haciendo === 'reabrir'} onClick={() => void ejecutar('reabrir', sesionActual((s) => servicio.reabrirMesa(mesa.id, s)))}>
              Reabrir la mesa
            </Boton>
          )}
          {mesa.estado === 'pagada' && puede('mesa_limpia') && (
            <Boton compacto onClick={() => setHoja({ tipo: 'limpia' })}>
              Mesa limpia
            </Boton>
          )}
          {puede('cambiar_entrada') && (
            <Boton
              compacto
              variante="fantasma"
              cargando={haciendo === 'entrada'}
              onClick={() => void ejecutar('entrada', sesionActual((s) => servicio.cambiarEntrada(mesa.id, s, !mesa.entrada_cerrada)))}
            >
              {mesa.entrada_cerrada ? 'Abrir la entrada' : 'Cerrar la entrada'}
            </Boton>
          )}
          {(!hayCargosSinPagar || puede('liberar_con_cargos')) && (
            <Boton compacto variante="fantasma" onClick={() => setHoja({ tipo: 'liberar', conCargos: hayCargosSinPagar })}>
              {hayCargosSinPagar ? 'Liberar con cargos' : 'Liberar la mesa'}
            </Boton>
          )}
        </div>
      )}
      {mesa.entrada_cerrada && <p className={estilos.estado}>La entrada está cerrada: quien escanee pedirá permiso.</p>}
      {detalle.miembros.length > 0 && (
        <section className={estilos.seccion} aria-label="Comensales">
          <h3>
            Comensales · {mesa.listos} de {mesa.comensales} listos
          </h3>
          {detalle.miembros
            .filter((m) => m.cuenta.estado !== 'retirado')
            .map((m) => (
              <TarjetaComensal key={m.id} miembro={m} puede={puede} acciones={acciones} haciendo={haciendo} />
            ))}
        </section>
      )}
      {detalle.comandas.length === 0 ? (
        <p className={estilos.vacio}>Sin comandas todavía.</p>
      ) : (
        [...detalle.comandas]
          .sort((a, b) => b.secuencia - a.secuencia)
          .map((c) => (
            <Comanda
              key={c.id}
              comanda={c}
              ahora={ahora}
              haciendo={haciendo}
              onAccion={ejecutar}
              servicio={servicio}
              puedeCancelar={puede('cancelar_item') && sesion === c.sesion_id}
              onCancelar={(itemId, nombre) => setHoja({ tipo: 'cancelar', itemId, nombre })}
            />
          ))
      )}
      <Hojas
        hoja={hoja}
        alCerrar={() => setHoja(null)}
        detalle={detalle}
        puede={puede}
        quedanPidiendo={quedanPidiendo}
        hayFlotante={hayFlotante}
        alHacer={(clave, fn) => void ejecutar(clave, sesionActual(fn))}
        servicio={servicio}
        abrir={setHoja}
      />
    </section>
  );
}

interface PropsHojas {
  hoja: Hoja | null;
  alCerrar: () => void;
  detalle: MesaDetalleOp;
  puede: (p: Permiso) => boolean;
  quedanPidiendo: (excepto: string) => boolean;
  hayFlotante: boolean;
  servicio: ServicioOp;
  alHacer: (clave: string, fn: (sesion: string) => Promise<MesaDetalleOp>) => void;
  abrir: (h: Hoja) => void;
}

function Hojas({ hoja, alCerrar, detalle, puede, quedanPidiendo, hayFlotante, servicio, alHacer, abrir }: PropsHojas) {
  const mesa = detalle.mesa;
  if (!hoja) return null;
  switch (hoja.tipo) {
    case 'validar': {
      const c = hoja.miembro.cuenta;
      const m = hoja.miembro;
      return (
        <Confirmar
          abierta
          onCerrar={alCerrar}
          titulo={`Validar el pago de ${nombreDe(m)}`}
          descripcion={`consumo ${pesos(c.consumo_centavos)} · propina ${pesos(c.propina_centavos ?? 0)} · cobrar ${pesos(c.total_a_cobrar_centavos)}`}
          etiqueta={`Sí, cobré ${pesos(c.total_a_cobrar_centavos)}`}
          onConfirmar={() => alHacer(m.id, (s) => servicio.validarPago(m.id, s))}
        >
          <p className={estilos.nota}>Carta no cobra: sólo registra que ya cobraste. La propina se anota a tu nombre.</p>
        </Confirmar>
      );
    }
    case 'cerrar_todas':
      return (
        <Confirmar
          abierta
          onCerrar={alCerrar}
          titulo="Cerrar todas las cuentas"
          descripcion="Se cierra la cuenta de cada comensal y se descarta lo que no confirmó."
          etiqueta="Cerrar todas"
          onConfirmar={() => alHacer('cerrar_todas', (s) => servicio.cerrarCuentasMesa(mesa.id, s))}
        >
          {hayFlotante && <p className={estilos.nota}>Hay una cuenta flotante: primero hay que liberarla con cargos o pasarla.</p>}
        </Confirmar>
      );
    case 'limpia':
      return (
        <Confirmar
          abierta
          onCerrar={alCerrar}
          titulo={`Mesa ${mesa.numero} limpia`}
          descripcion="Termina la sesión y deja pasar a quien esté esperando."
          etiqueta="Sí, está limpia"
          onConfirmar={() => alHacer('limpia', (s) => servicio.mesaLimpia(mesa.id, s))}
        />
      );
    case 'liberar':
      return (
        <Confirmar
          abierta
          onCerrar={alCerrar}
          titulo={hoja.conCargos ? 'Liberar con cargos' : 'Liberar la mesa'}
          descripcion={
            hoja.conCargos
              ? 'Queda anotada como «liberada sin pago verificado»: hay consumo que nadie validó.'
              : 'La mesa no tiene consumo por pagar: se libera y todos salen de ella.'
          }
          etiqueta={hoja.conCargos ? 'Liberar con cargos' : 'Liberar'}
          onConfirmar={() => alHacer('liberar', (s) => servicio.liberar(mesa.id, s, hoja.conCargos))}
        />
      );
    case 'quitar':
      return (
        <Confirmar
          abierta
          onCerrar={alCerrar}
          titulo={`Quitar a ${nombreDe(hoja.miembro)}`}
          descripcion="Sale de la mesa y su teléfono lo sabe. Sólo si no responde por ningún platillo."
          etiqueta="Quitar de la mesa"
          onConfirmar={() => alHacer(hoja.miembro.id, (s) => servicio.quitar(hoja.miembro.id, s))}
        />
      );
    case 'perdio': {
      const sola = !quedanPidiendo(hoja.miembro.id);
      return (
        <Confirmar
          abierta
          onCerrar={alCerrar}
          titulo={`${nombreDe(hoja.miembro)} perdió su lugar`}
          descripcion="Sale de la mesa y su cuenta queda flotante: sigue debiendo lo que pidió."
          etiqueta="Perdió su lugar"
          onConfirmar={() => alHacer(hoja.miembro.id, (s) => servicio.perdioSuLugar(hoja.miembro.id, s))}
        >
          {sola && <p className={estilos.nota}>Nadie más sigue pidiendo: su cuenta quedará flotante y sólo se libera con «Liberar con cargos».</p>}
        </Confirmar>
      );
    }
    case 'cancelar':
      return (
        <Confirmar
          abierta
          onCerrar={alCerrar}
          titulo={`Cancelar ${hoja.nombre}`}
          descripcion="Sólo antes de que la cocina empiece. Deja de contar en la cuenta."
          etiqueta="Cancelar el platillo"
          onConfirmar={() => alHacer(hoja.itemId, (s) => servicio.cancelarItem(hoja.itemId, s))}
        />
      );
    case 'pasar': {
      const origen = hoja.miembro;
      const destinos = detalle.miembros.filter((m) => m.id !== origen.id && m.cuenta.estado === 'pidiendo');
      return (
        <HojaInferior abierta onCerrar={alCerrar} titulo={`Pasar la cuenta de ${nombreDe(origen)}`} descripcion="Todos sus cargos pasan a quien elijas, sin que tenga que aceptar.">
          <div className={estilos.hoja}>
            {destinos.length === 0 ? (
              <p className={estilos.nota}>Nadie más sigue pidiendo en la mesa.</p>
            ) : (
              destinos.map((d) => (
                <Boton key={d.id} ancho variante="secundario" onClick={() => alHacer(origen.id, (s) => servicio.pasarCuenta(origen.id, s, d.id))}>
                  Pasar a {nombreDe(d)}
                </Boton>
              ))
            )}
            <Boton ancho variante="fantasma" onClick={alCerrar}>
              Ahora no
            </Boton>
          </div>
        </HojaInferior>
      );
    }
    case 'correcciones': {
      const m = hoja.miembro;
      const cargos = m.cuenta.partidas.some((p) => p.estado === 'vigente');
      return (
        <HojaInferior abierta onCerrar={alCerrar} titulo={`Correcciones de ${nombreDe(m)}`} descripcion={cargos ? 'Tiene platillos pedidos.' : 'No tiene platillos pedidos.'}>
          <div className={estilos.hoja}>
            {puede('quitar_comensal') && !cargos && (
              <Boton ancho variante="secundario" onClick={() => abrir({ tipo: 'quitar', miembro: m })}>
                Quitar de la mesa
              </Boton>
            )}
            {puede('pasar_cuenta') && cargos && (
              <Boton ancho variante="secundario" onClick={() => abrir({ tipo: 'pasar', miembro: m })}>
                Pasar la cuenta
              </Boton>
            )}
            {puede('quitar_comensal') && cargos && m.cuenta.estado === 'pidiendo' && (
              <Boton ancho variante="secundario" onClick={() => abrir({ tipo: 'perdio', miembro: m })}>
                Perdió su lugar
              </Boton>
            )}
            <Boton ancho variante="fantasma" onClick={alCerrar}>
              Cerrar
            </Boton>
          </div>
        </HojaInferior>
      );
    }
  }
}

interface PropsComanda {
  comanda: ComandaOp;
  ahora: number;
  haciendo: string | null;
  servicio: ServicioOp;
  puedeCancelar: boolean;
  onAccion: (clave: string, hacer: () => Promise<ComandaOp | LlamadaOp | MesaDetalleOp>) => Promise<void>;
  onCancelar: (itemId: string, nombre: string) => void;
}

function Comanda({ comanda, ahora, haciendo, servicio, puedeCancelar, onAccion, onCancelar }: PropsComanda) {
  return (
    <Tarjeta className={estilos.comanda} aria-label={`Comanda ${comanda.secuencia}`}>
      <div className={estilos.comandaCabeza}>
        <strong>Comanda {comanda.secuencia}</strong>
        <Chip tono={comanda.estado === 'abierta' ? 'vino' : comanda.estado === 'atendida' ? 'dorado' : 'neutro'}>{ETIQUETA_COMANDA[comanda.estado]}</Chip>
      </div>
      <span className={estilos.nota}>
        {textoMinutos(minutosDesde(comanda.creada_en, ahora))}
        {comanda.atendida_por ? ` · atendió ${comanda.atendida_por}` : ''}
      </span>
      {comanda.por_comensal.map((p) => (
        <div key={p.miembro_id} className={estilos.comensal}>
          <h4>
            <Avatar nombre={p.alias} tamano="chico" /> {p.alias}
          </h4>
          <ul>
            {p.items.map((i) => (
              <li key={i.item_id} className={i.estado === 'cancelado_personal' ? estilos.cancelado : undefined}>
                {i.cantidad} × {i.nombre}
                {i.notas && <span className={estilos.nota}> — {i.notas}</span>}
                {i.estado === 'cancelado_personal' && <span className={estilos.nota}> (cancelado)</span>}
                {i.estado === 'vigente' && comanda.estado === 'abierta' && puedeCancelar && (
                  <Boton compacto variante="fantasma" aria-label={`Cancelar ${i.nombre} de ${p.alias}`} onClick={() => onCancelar(i.item_id, i.nombre)}>
                    Cancelar
                  </Boton>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
      <span className={estilos.total}>Total estimado {dinero(comanda.total_estimado)}</span>
      {comanda.estado === 'abierta' && (
        <Boton ancho cargando={haciendo === comanda.id} onClick={() => void onAccion(comanda.id, () => servicio.atenderComanda(comanda.id))}>
          Atender
        </Boton>
      )}
      {comanda.estado === 'atendida' && (
        <Boton ancho variante="secundario" cargando={haciendo === comanda.id} onClick={() => void onAccion(comanda.id, () => servicio.servirComanda(comanda.id))}>
          Servida
        </Boton>
      )}
    </Tarjeta>
  );
}
