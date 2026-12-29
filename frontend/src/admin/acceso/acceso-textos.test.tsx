import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { crearTextosSimulados, SIN_TEXTOS, textosPublicados } from '../../mocks/textosDelPanelSimulados';
import AreaOperador from '../Area';
// Su trozo perezoso, ya cargado: con la máquina ocupada tarda más que el segundo que espera `findBy`.
import '../AreaConSesion';
import { ContextoTextos } from '../textos/textosDelPanel';
import type { AlCambiarSesion, ProveedorAcceso } from './proveedor';
import type { FabricaProveedor } from './Sesion';

/** Nadie ha entrado. */
const sinSesion = (async () =>
  ({
    entrarConGoogle: vi.fn(async () => {}),
    enviarEnlace: vi.fn(async () => {}),
    esEnlace: vi.fn(async () => false),
    completarEnlace: vi.fn(async () => {}),
    entrarOtraVezConGoogle: vi.fn(async () => 't'),
    completarEnlaceOtraVez: vi.fn(async () => 't'),
    renovar: vi.fn(async () => null as string | null),
    salir: vi.fn(async () => {}),
    suscribir: vi.fn((cambio: AlCambiarSesion) => {
      queueMicrotask(() => cambio(null, null));
      return () => {};
    }),
  }) satisfies ProveedorAcceso) as FabricaProveedor;

async function montar(textos: ReturnType<typeof crearTextosSimulados>) {
  const vista = render(
    <MemoryRouter initialEntries={['/admin/acceso']}>
      <ContextoTextos.Provider value={textos.textos}>
        <Routes>
          <Route path="/admin/*" element={<AreaOperador fabrica={sinSesion} />} />
        </Routes>
      </ContextoTextos.Provider>
    </MemoryRouter>,
  );
  await screen.findByRole('button', { name: 'Entrar con Google' });
  return vista;
}

const aviso = () => screen.queryByRole('region', { name: 'Aviso de privacidad' });
const unMomento = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

describe('el aviso corto del dueño en la entrada', () => {
  // @ac AC-49.16 AC-49.4
  it('sale abierto debajo de todo lo que se toca para entrar, que no lo espera, y enlaza el completo en otra pestaña', async () => {
    const textos = crearTextosSimulados();
    const { container } = await montar(textos);
    const antes = [...container.querySelectorAll('button, input')];
    expect(aviso()).toBeNull();
    for (const boton of screen.getAllByRole('button')) expect(boton).toBeEnabled();
    textos.contestar(textosPublicados());
    const corto = await screen.findByRole('region', { name: 'Aviso de privacidad' });
    expect(corto).toHaveTextContent('Aviso corto de prueba');
    // Los mismos botones, y el aviso después de todos: no se mueven.
    expect([...container.querySelectorAll('button, input')]).toEqual(antes);
    for (const e of antes) expect(e.compareDocumentPosition(corto) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const completo = screen.getByRole('link', { name: 'el aviso' });
    expect(completo).toHaveAttribute('href', '/privacidad');
    expect(completo).toHaveAttribute('target', '_blank');
  });

  // @ac AC-49.5
  it('sin publicar, caído o a medias, la entrada es la de siempre', async () => {
    const pantallas: string[] = [];
    for (const respuesta of [SIN_TEXTOS, new ErrorApi(503, 'SERVICIO_OCUPADO', 'x'), new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'x'), { publicados: true }]) {
      const textos = crearTextosSimulados(respuesta);
      const { container, unmount } = await montar(textos);
      await unMomento();
      expect(aviso()).toBeNull();
      pantallas.push(container.innerHTML.replace(/:r[0-9a-z]+:/g, ':id:'));
      unmount();
      textos.textos.detener();
    }
    expect(new Set(pantallas).size).toBe(1);
  });
});
