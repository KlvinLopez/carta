import { Avatar, Boton, Chip, Palomita, Tarjeta, useCambios } from '../compartido/componentes';
import estilos from './Personal.module.css';
import type { MiembroOp, Permiso } from './servicio';
import { pesos } from './textos';

/** «Ana ●1»: dos comensales con el mismo alias se distinguen por su número (AC-31.9). */
export const nombreDe = (m: Pick<MiembroOp, 'alias' | 'numero_alias'>) => (m.numero_alias ? `${m.alias} ●${m.numero_alias}` : m.alias);

const ORDEN: Record<NonNullable<MiembroOp['orden']>, string> = {
  armando: 'armando',
  lista: 'lista',
  no_va_a_pedir: 'no va a pedir',
  enviada: 'enviada',
};

/** El estado de cada comensal en el detalle: «Ana · lista», «Luis · armando», «Sofía · no va a pedir». */
export function estadoDelComensal(m: MiembroOp): string {
  switch (m.cuenta.estado) {
    case 'cuenta_cerrada':
      return 'cuenta cerrada';
    case 'pagada':
      return 'pagada';
    case 'flotante':
      return 'cuenta en la mesa';
    case 'retirado':
      return 'retirado';
    default:
      return m.orden ? ORDEN[m.orden] : 'sin pedir';
  }
}

export interface AccionesComensal {
  cerrar(m: MiembroOp): void;
  reabrir(m: MiembroOp): void;
  validar(m: MiembroOp): void;
  correcciones(m: MiembroOp): void;
}

interface Props {
  miembro: MiembroOp;
  puede: (p: Permiso) => boolean;
  acciones: AccionesComensal;
  haciendo: ReadonlySet<string>;
}

/** Un comensal: su estado, su cuenta (consumo, propina declarada y total a cobrar, AC-37.6) y lo que el permiso deja. */
export function TarjetaComensal({ miembro: m, puede, acciones, haciendo }: Props) {
  const c = m.cuenta;
  const cambiosDeEstado = useCambios(c.estado);
  const verCuenta = c.estado !== 'retirado' && (c.consumo_centavos > 0 || c.estado === 'cuenta_cerrada' || c.estado === 'pagada');
  const ocupado = haciendo.has(m.id);
  return (
    // Enfocable: el aviso de la mesa lleva hasta la cuenta que quedó en ella (AC-30.14).
    <Tarjeta className={estilos.cuenta} aria-label={`Comensal ${nombreDe(m)}`} data-miembro={m.id} tabIndex={-1}>
      <div className={estilos.cuentaCabeza}>
        <strong>
          <Avatar nombre={m.alias} tamano="chico" /> {nombreDe(m)} · {estadoDelComensal(m)}
        </strong>
        {c.aviso_pagado_en && c.estado !== 'pagada' && <Chip tono="dorado">Avisó que pagó</Chip>}
        {c.estado !== 'retirado' && (m.no_lo_conocen ?? 0) > 0 && <Chip tono="dorado">{m.no_lo_conocen === 1 ? 'Uno dice que no lo conoce' : `${m.no_lo_conocen} dicen que no lo conocen`}</Chip>}
        {c.estado === 'pagada' && (
          <Chip tono="exito">
            <Palomita animada={cambiosDeEstado > 0} />
            Pagada{c.pago_validado?.por.nombre ? ` · ${c.pago_validado.por.nombre}` : ''}
          </Chip>
        )}
      </div>
      {verCuenta && (
        <span className={estilos.cifrasCuenta}>
          consumo {pesos(c.consumo_centavos)} · propina {pesos(c.propina_centavos ?? 0)} · cobrar {pesos(c.total_a_cobrar_centavos)}
        </span>
      )}
      {c.cerrada && c.estado === 'cuenta_cerrada' && c.cerrada.por.nombre && <span className={estilos.nota}>La cerró {c.cerrada.por.nombre}.</span>}
      <div className={estilos.barra}>
        {c.estado === 'pidiendo' && puede('cerrar_cuenta_comensal') && (
          <Boton compacto variante="secundario" cargando={ocupado} aria-label={`Cerrar la cuenta de ${nombreDe(m)}`} onClick={() => acciones.cerrar(m)}>
            Cerrar la cuenta
          </Boton>
        )}
        {c.estado === 'cuenta_cerrada' && puede('validar_pago') && (
          <Boton compacto cargando={ocupado} aria-label={`Validar el pago de ${nombreDe(m)}`} onClick={() => acciones.validar(m)}>
            Validar el pago
          </Boton>
        )}
        {c.estado === 'cuenta_cerrada' && puede('reabrir') && (
          <Boton compacto variante="fantasma" cargando={ocupado} aria-label={`Reabrir la cuenta de ${nombreDe(m)}`} onClick={() => acciones.reabrir(m)}>
            Reabrir la cuenta
          </Boton>
        )}
        {c.estado !== 'retirado' && c.estado !== 'pagada' && (puede('quitar_comensal') || puede('pasar_cuenta')) && (
          <Boton compacto variante="fantasma" disabled={ocupado} aria-label={`Correcciones de ${nombreDe(m)}`} onClick={() => acciones.correcciones(m)}>
            Correcciones
          </Boton>
        )}
      </div>
    </Tarjeta>
  );
}
