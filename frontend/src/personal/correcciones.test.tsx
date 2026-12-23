import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../compartido/http';
import { idMesa } from '../mocks/servicioOpSimulado';
import { montarMesa, screen } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});
afterEach(() => vi.useRealTimers());

const comensal = (alias: string) => screen.getByLabelText(`Comensal ${alias}`);

describe('cancelar un ítem antes de la cocina', () => {
  // @ac AC-31.5
  it('lo deja «cancelado» y baja la cuenta; con la comanda ya atendida el botón no existe', async () => {
    const { op, u } = await montarMesa(2, (o) => {
      o.abrirMesa(2, [{ alias: 'Ana' }, { alias: 'Beto' }]);
      o.crearComanda(2, [{ nombre: 'Cochinita pibil', cantidad: 2 }]);
    });
    expect(comensal('Ana')).toHaveTextContent('consumo $290.00');
    await u.click(screen.getByRole('button', { name: 'Cancelar Cochinita pibil de Ana' }));
    await u.click(await screen.findByRole('button', { name: 'Cancelar el platillo' }));
    expect(await screen.findByText('(cancelado)')).toBeInTheDocument();
    expect(op.llamadas.find((l) => l.metodo === 'cancelarItem')?.argumentos[1]).toBe(op.mesas[1]!.sesion_id);
    expect(screen.queryByRole('button', { name: /^Cancelar Cochinita/ })).not.toBeInTheDocument();
  });

  // @ac AC-31.5
  it('con la cocina ya empezada se ve el mensaje del servidor tal cual, sin reescribirlo', async () => {
    const { op, u } = await montarMesa(2, (o) => {
      o.abrirMesa(2, [{ alias: 'Ana' }]);
      o.crearComanda(2);
    });
    op.fallarSiguiente('cancelarItem', new ErrorApi(409, 'COCINA_YA_EMPEZO', 'La cocina ya empezó esta comanda: avísale a la cocina.'));
    await u.click(screen.getByRole('button', { name: 'Cancelar Cochinita pibil de Ana' }));
    await u.click(await screen.findByRole('button', { name: 'Cancelar el platillo' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('La cocina ya empezó esta comanda: avísale a la cocina.');
  });

  it('una comanda atendida ya no ofrece cancelar sus ítems', async () => {
    const { op } = await montarMesa(2, (o) => {
      o.abrirMesa(2, [{ alias: 'Ana' }]);
      o.crearComanda(2);
    });
    await op.servicio.atenderComanda(op.comandas[0]!.id);
    await vi.waitFor(() => expect(screen.getAllByText('En cocina').length).toBeGreaterThan(0));
    expect(screen.queryByRole('button', { name: /^Cancelar Cochinita/ })).not.toBeInTheDocument();
  });
});

describe('cerrar la cuenta de un comensal por él', () => {
  // @ac AC-31.3
  it('queda dicho quién la cerró', async () => {
    const { u, op } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Carla', consumo: 14500 }, { alias: 'Ana' }]));
    await u.click(screen.getByRole('button', { name: 'Cerrar la cuenta de Carla' }));
    await vi.waitFor(() => expect(comensal('Carla')).toHaveTextContent('La cerró Luis Ortega.'));
    expect(op.llamadas.find((l) => l.metodo === 'cerrarCuenta')?.argumentos[1]).toBe(op.mesas[1]!.sesion_id);
  });
});

describe('quitar, pasar la cuenta y dejarla en la mesa', () => {
  // @ac AC-31.1
  it('quita a quien no responde por nada; repetirlo (dos teléfonos) no asusta', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana', consumo: 14500 }, { alias: 'Comensal 5' }]));
    await u.click(screen.getByRole('button', { name: 'Correcciones de Comensal 5' }));
    expect(await screen.findByRole('button', { name: 'Quitar de la mesa' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pasar la cuenta' })).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Quitar de la mesa' }));
    await u.click(await screen.findByRole('button', { name: 'Quitar de la mesa' }));
    await vi.waitFor(() => expect(screen.queryByLabelText('Comensal Comensal 5')).not.toBeInTheDocument());
    expect(op.llamadas.find((l) => l.metodo === 'quitar')?.argumentos[1]).toBe(op.mesas[1]!.sesion_id);
  });

  // @ac AC-31.1
  it('COMENSAL_FUERA_DE_LA_MESA al repetir un quitar: «ya estaba hecho», sin alerta', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana', consumo: 14500 }, { alias: 'Dani' }]));
    op.fallarSiguiente('quitar', new ErrorApi(409, 'COMENSAL_FUERA_DE_LA_MESA', 'Ese comensal ya no está en la mesa.'));
    await u.click(screen.getByRole('button', { name: 'Correcciones de Dani' }));
    await u.click(await screen.findByRole('button', { name: 'Quitar de la mesa' }));
    await u.click(await screen.findByRole('button', { name: 'Quitar de la mesa' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Ya estaba hecho');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-31.2
  it('con cargos no se ofrece quitar: se ofrece pasar la cuenta o «Dejar su cuenta en la mesa»', async () => {
    const { u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Dani', consumo: 14500 }, { alias: 'Ana' }]));
    await u.click(screen.getByRole('button', { name: 'Correcciones de Dani' }));
    expect(await screen.findByRole('button', { name: 'Pasar la cuenta' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dejar su cuenta en la mesa' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Quitar de la mesa' })).not.toBeInTheDocument();
  });

  // @ac AC-31.7
  it('pasar la cuenta mueve todos los cargos al destino y retira al origen', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Comensal 2', consumo: 48000 }, { alias: 'Comensal 6', consumo: 1000 }]));
    await u.click(screen.getByRole('button', { name: 'Correcciones de Comensal 2' }));
    await u.click(await screen.findByRole('button', { name: 'Pasar la cuenta' }));
    await u.click(await screen.findByRole('button', { name: 'Pasar a Comensal 6' }));
    await vi.waitFor(() => expect(screen.queryByLabelText('Comensal Comensal 2')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Comensal Comensal 6')).toHaveTextContent('consumo $490.00');
    const [, , destino] = op.llamadas.find((l) => l.metodo === 'pasarCuenta')!.argumentos as string[];
    expect(destino).toBe(op.miembros[idMesa(2)]![1]!.id);
  });

  // @ac AC-31.7
  it('un destino que ya no sirve muestra el mensaje del servidor', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Dani', consumo: 14500 }, { alias: 'Ana' }]));
    op.fallarSiguiente('pasarCuenta', new ErrorApi(409, 'DESTINO_NO_DISPONIBLE', 'Esa cuenta ya no admite más cargos: elige a quien siga pidiendo.'));
    await u.click(screen.getByRole('button', { name: 'Correcciones de Dani' }));
    await u.click(await screen.findByRole('button', { name: 'Pasar la cuenta' }));
    await u.click(await screen.findByRole('button', { name: 'Pasar a Ana' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Esa cuenta ya no admite más cargos');
  });

  // @ac AC-31.7
  it('si un comensal ya la tomó, dice quién la tiene, cierra la hoja y relee la mesa; pasarla a quien ya la tiene sí es «ya estaba hecho»', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Dani', consumo: 14500, cuenta: 'flotante' }, { alias: 'Beto', consumo: 1000 }, { alias: 'Carla' }]));
    const [dani, beto] = op.miembros[idMesa(2)]!;
    const sesion = op.mesas[1]!.sesion_id!;
    await u.click(screen.getByRole('button', { name: 'Correcciones de Dani' }));
    await u.click(await screen.findByRole('button', { name: 'Pasar la cuenta' }));
    op.tomarCuenta(2, 'Dani', 'Beto', false); // el aviso de la línea todavía no llega: la hoja sigue ofreciendo pasarla
    await u.click(await screen.findByRole('button', { name: 'Pasar a Carla' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('La cuenta de Dani la tiene Beto.');
    expect(screen.queryByText(/Ya estaba hecho/)).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await vi.waitFor(() => expect(comensal('Beto')).toHaveTextContent('consumo $155.00'));
    expect(screen.queryByLabelText('Comensal Dani')).not.toBeInTheDocument();
    expect(comensal('Carla')).not.toHaveTextContent('consumo');
    await expect(op.servicio.pasarCuenta(dani!.id, sesion, beto!.id)).rejects.toMatchObject({ codigo: 'COMENSAL_FUERA_DE_LA_MESA' });
  });

  // @ac AC-31.8
  it('«Dejar su cuenta en la mesa» la deja como «cuenta en la mesa», y cerrar todas se niega con el mensaje del servidor', async () => {
    const { u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Dani', consumo: 14500 }, { alias: 'Ana' }]), { rol: 'capitan' });
    await u.click(screen.getByRole('button', { name: 'Correcciones de Dani' }));
    await u.click(await screen.findByRole('button', { name: 'Dejar su cuenta en la mesa' }));
    // Quedan otros pidiendo: la confirmación no necesita la advertencia de la cuenta que queda sola.
    expect(screen.queryByText(/Nadie más sigue pidiendo/)).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Dejar su cuenta en la mesa' })).toHaveTextContent(
      'Dani sale de la mesa y su cuenta se queda en la mesa: sigue debiendo lo que pidió.',
    );
    await u.click(screen.getAllByRole('button', { name: 'Dejar su cuenta en la mesa' }).at(-1)!);
    await vi.waitFor(() => expect(comensal('Dani')).toHaveTextContent('Dani · cuenta en la mesa'));
    await u.click(screen.getByRole('button', { name: 'Cerrar todas las cuentas' }));
    expect(await screen.findByText('Hay una cuenta en la mesa: primero hay que liberarla con cargos o pasarla.')).toBeInTheDocument();
    await u.click(await screen.findByRole('button', { name: 'Cerrar todas' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Hay una cuenta en la mesa: pásala antes de cerrar la mesa.');
    expect(document.body.textContent).not.toMatch(/flotante|perdió su lugar/i);
  });

  // @ac AC-31.8
  it('si nadie más sigue pidiendo, la confirmación avisa en una línea que sólo se libera con cargos, y no lo bloquea', async () => {
    const { u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Dani', consumo: 14500 }]));
    await u.click(screen.getByRole('button', { name: 'Correcciones de Dani' }));
    await u.click(await screen.findByRole('button', { name: 'Dejar su cuenta en la mesa' }));
    expect(await screen.findByText('Nadie más sigue pidiendo: la cuenta quedará en la mesa y sólo puede liberarla con cargos el dueño o, si lo permite, un capitán.')).toBeInTheDocument();
    await u.click(screen.getAllByRole('button', { name: 'Dejar su cuenta en la mesa' }).at(-1)!);
    await vi.waitFor(() => expect(comensal('Dani')).toHaveTextContent('cuenta en la mesa'));
  });

  // @ac AC-31.9
  it('una cuenta con cargos validados da el mensaje del servidor al quitar', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Dani' }, { alias: 'Ana' }]));
    op.fallarSiguiente('quitar', new ErrorApi(409, 'CARGOS_VALIDADOS', 'Tiene platillos que la cocina ya hizo: pasa su cuenta o usa «Dejar su cuenta en la mesa».'));
    await u.click(screen.getByRole('button', { name: 'Correcciones de Dani' }));
    await u.click(await screen.findByRole('button', { name: 'Quitar de la mesa' }));
    await u.click(await screen.findByRole('button', { name: 'Quitar de la mesa' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('usa «Dejar su cuenta en la mesa»');
  });
});

describe('lo que el permiso no da no se muestra', () => {
  // @ac AC-31.10
  it('sin permisos no hay cerrar cuenta, validar, correcciones, cancelar ni liberar con cargos', async () => {
    await montarMesa(
      2,
      (o) => {
        o.abrirMesa(2, [{ alias: 'Ana', cuenta: 'cuenta_cerrada', consumo: 14500 }, { alias: 'Beto', consumo: 5000 }]);
        o.crearComanda(2);
      },
      { permisos: [] },
    );
    for (const nombre of [/^Cerrar la cuenta/, /^Validar el pago/, /^Correcciones/, /^Cancelar /, /^Reabrir/, /^Liberar con cargos/, /^Cerrar todas/]) {
      expect(screen.queryByRole('button', { name: nombre })).not.toBeInTheDocument();
    }
  });
});

describe('permisos de las correcciones', () => {
  // @ac AC-31.10
  it('sin quitar_comensal no hay «Dejar su cuenta en la mesa» ni «Quitar de la mesa»; con pasar_cuenta sí hay «Pasar la cuenta»', async () => {
    const { u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Dani', consumo: 14500 }, { alias: 'Ana' }, { alias: 'Eva' }]), { permisos: ['pasar_cuenta'] });
    await u.click(screen.getByRole('button', { name: 'Correcciones de Dani' }));
    expect(await screen.findByRole('button', { name: 'Pasar la cuenta' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Dejar su cuenta en la mesa' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Quitar de la mesa' })).not.toBeInTheDocument();
    await u.keyboard('{Escape}');
    await u.click(await screen.findByRole('button', { name: 'Correcciones de Eva' }));
    await screen.findByText('No tiene platillos pedidos.');
    expect(screen.queryByRole('button', { name: 'Quitar de la mesa' })).not.toBeInTheDocument();
  });
});
