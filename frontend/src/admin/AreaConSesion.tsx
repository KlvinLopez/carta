import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';

import { Cargando } from '../compartido/pantalla/Cargando';
import { estilosPantalla } from '../compartido/pantalla/Pantalla';
import { NoEncontrada } from '../compartido/pantalla/NoEncontrada';
import Acceso from './acceso/Acceso';
import { SesionProvider, useSesion, type FabricaProveedor } from './acceso/Sesion';
import Armazon from './armazon/Armazon';
import { EsteTelefonoProvider } from './avisos/EsteTelefono';

// El asistente de alta (T-1.11) es un trozo aparte: sólo se descarga al entrar en /admin/alta.
const AsistenteAlta = lazy(() => import('./alta/Asistente'));
// La pantalla Menú (T-1.12) también: lista, editor, recorte de foto y arrastre viajan en su propio trozo.
const PantallaMenu = lazy(() => import('./menu/PantallaMenu'));
// Mesas, Personal y Ajustes (T-1.13): cada una en su trozo, fuera de la carga inicial.
const PantallaMesas = lazy(() => import('./mesas/PantallaMesas'));
const PantallaPersonal = lazy(() => import('./personal/PantallaPersonal'));
const PantallaAjustes = lazy(() => import('./ajustes/PantallaAjustes'));
// Pedidos en vivo (T-3.7): la vista del personal (lista, detalle y su canal) en su propio trozo.
const PantallaPedidos = lazy(() => import('./pedidos/PantallaPedidos'));

/** Con otra cuenta empieza de cero: lo escrito por la anterior no sigue en pantalla (T-4.69). */
function AsistenteDeLaCuenta() {
  const { estado } = useSesion();
  return <AsistenteAlta key={estado.tipo === 'con-sesion' ? (estado.usuario.correo ?? '') : ''} />;
}

/** Mientras baja el trozo de una sección. */
function Preparando({ texto, children }: { texto: string; children: ReactNode }) {
  return (
    <Suspense
      fallback={
        <div className={estilosPantalla.centrado} role="status" aria-live="polite">
          <div className={estilosPantalla.espera} aria-hidden="true" />
          <p className={estilosPantalla.texto}>{texto}</p>
        </div>
      }
    >
      {children}
    </Suspense>
  );
}

/** Todo lo que no es `/admin/acceso` exige sesión; sin ella se vuelve al acceso recordando adónde iba. */
function RutaProtegida() {
  const { estado } = useSesion();
  const ubicacion = useLocation();
  if (estado.tipo === 'cargando') return <Cargando texto="Preparando tu panel…" />;
  if (estado.tipo !== 'con-sesion') {
    return <Navigate to="/admin/acceso" replace state={{ desde: `${ubicacion.pathname}${ubicacion.search}${ubicacion.hash}` }} />;
  }
  return <Outlet />;
}

/**
 * El panel del operador (`/admin`), con su sesión. El SDK de Firebase entra con `import()` dinámico desde
 * `acceso/proveedor.ts`, así que sólo se descarga aquí, nunca en el bundle inicial ni en la página del enlace de un
 * correo (`Area.tsx`).
 * `fabrica` permite a las pruebas entregar un proveedor simulado.
 */
export default function AreaConSesion({ fabrica }: { fabrica?: FabricaProveedor }) {
  return (
    <SesionProvider fabrica={fabrica}>
      <EsteTelefonoProvider>
        <Routes>
          <Route path="acceso" element={<Acceso />} />
          <Route element={<RutaProtegida />}>
            <Route
              path="alta"
              element={
                <Suspense fallback={<Cargando texto="Preparando el asistente…" />}>
                  <AsistenteDeLaCuenta />
                </Suspense>
              }
            />
            <Route element={<Armazon />}>
              <Route index element={<Navigate to="menu" replace />} />
              <Route
                path="menu"
                element={
                  <Preparando texto="Preparando tu menú…">
                    <PantallaMenu />
                  </Preparando>
                }
              />
              <Route
                path="mesas"
                element={
                  <Preparando texto="Preparando tus mesas…">
                    <PantallaMesas />
                  </Preparando>
                }
              />
              <Route
                path="personal"
                element={
                  <Preparando texto="Preparando a tu equipo…">
                    <PantallaPersonal />
                  </Preparando>
                }
              />
              <Route
                path="pedidos/*"
                element={
                  <Preparando texto="Preparando tus pedidos…">
                    <PantallaPedidos />
                  </Preparando>
                }
              />
              <Route
                path="ajustes"
                element={
                  <Preparando texto="Preparando tus ajustes…">
                    <PantallaAjustes />
                  </Preparando>
                }
              />
            </Route>
          </Route>
          <Route
            path="*"
            element={
              <NoEncontrada
                texto="Esta sección no existe en tu panel. Vuelve al menú para seguir."
                destino="/admin/menu"
                enlace="Ir a mi panel"
              />
            }
          />
        </Routes>
      </EsteTelefonoProvider>
    </SesionProvider>
  );
}
