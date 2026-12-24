# ADR-023 — El panel del dueño vive en su propia dirección, servido por la misma imagen

**Estado:** aceptada (Calvin, 2026-12-23, al aprobar la Spec 005; se construye con T-4.39 a T-4.43) · **Fecha:** 2026-12-22 · **Enmienda:** [ADR-016](ADR-016-service-worker-red-primero.md) (el *service worker* deja de cubrir el panel) y [02 §12](../../plan/02_Arquitectura_v1.md) (cabeceras y permisos por dirección) · **No cambia:** ADR-012, ADR-015, ADR-018 ni ADR-019 · **Especificación:** [`docs/specs/005-panel-en-su-subdominio/spec.md`](../../specs/005-panel-en-su-subdominio/spec.md) (US-43) · **Decisiones:** A3 y C6, puntos 1 y 4, del registro (`docs/plan/decisiones/registro.json`)

Las direcciones de este documento usan el nombre que Calvin aprobó en la tarjeta A18: `panel.carta.cooking` (staging: `panel-staging.carta.cooking`).

## Contexto

Hoy un solo contenedor sirve la API y las tres áreas de la PWA desde `carta.cooking`: `/m` (comensal), `/staff` (personal) y `/admin` (dueño). Para el navegador son **el mismo origen**. Un script que se cuele en una página del comensal tiene los mismos permisos que el panel.

Se comprobó en Chromium con el build de hoy (spec §10). Desde una página de `/m`, un script:
- leyó de IndexedDB el token de renovación de Firebase del dueño, que [no caduca por tiempo](https://firebase.google.com/docs/auth/admin/manage-sessions);
- abrió `/admin/personal` en una ventana, leyó su texto y encontró la cámara permitida.

T-4.17 dejó la cámara sólo en el documento de `/admin`, pero `Permissions-Policy` no separa rutas de un mismo origen (04 §11, fila de T-4.17, D3). Calvin decidió mover el panel a su propio subdominio antes de v0.3.0 (A3).

**Tres límites de esta medida, que conviene tener claros desde el principio:**
1. **Ninguna cabecera impide que otra página *abra* el panel**: cualquier sitio puede enlazarlo. Lo que se impide es verlo, manejarlo y leer lo que guarda.
2. **Los subdominios son otro origen, pero el mismo *sitio*.** `SameSite=Strict` no los separa, y una página de `carta.cooking` puede poner cookies para todo el dominio ([MDN, Set-Cookie](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie)). Por eso ninguna cookie puede bastar para autenticar al dueño: hoy es así, y se queda como regla.
3. **El alias y la nota para la cocina que escribe un comensal se pintan en el panel**, en Pedidos. Contra un texto malicioso guardado, el subdominio no ayuda. Ahí protegen React, la política de contenido (CSP) y Trusted Types. Por eso C6.1 va junto.

## Decisión

### 1. Una imagen y un servicio, con dos direcciones

El mismo servicio `api` de Railway contesta en `carta.cooking` y en `panel.carta.cooking`. Una variable nueva, `DOMINIO_PANEL`, es obligatoria en staging y producción y distinta de `DOMINIO`; sin ella la API no arranca (AC-43.5). Tampoco si no es del mismo dominio (las dos últimas partes del nombre): la carta manda ahí el enlace de acceso con su código, y una errata lo entregaría a otro sitio (revisión de T-4.39, 23 de diciembre de 2026).

**Costo:** 0 USD más al mes si cabe en el plan de hoy. Railway limita Hobby a [«2 custom domains per service»](https://docs.railway.com/networking/domains/working-with-domains) (consultado el 22 de diciembre de 2026) y no dice si cuenta por *environment*. Con el panel, `api` tendría dos en staging y dos en producción. Es un dato por conseguir en el panel de Railway, y se prueba primero en staging (tarjeta B23).

### 2. El servidor reparte por dirección y niega por omisión

Un filtro ASGI, por dentro del de cabeceras (su 404 las lleva) y por fuera de los límites y del cuerpo, decide con **una sola tabla**:

| Dirección | Qué contesta |
|---|---|
| Carta (`DOMINIO`) | `/`, `/index.html`, `/m`, `/staff`, `/api/v1/p`, `/api/v1/op`, `/sw.js`, el manifiesto, `/openapi.json` y `/metrics` (con `/metrics/prueba-de-error`). Además, los dos avisos de mudanza del punto 6 |
| Panel (`DOMINIO_PANEL`) | `/` (302 con `no-store` a `/admin`), `/admin`, `/panel-assets` (sus trozos, punto 4), `/api/v1/admin` y un `/sw.js` propio, que sólo apaga el que encuentre (punto 4) |
| Las dos | `/assets`, `/fonts`, los íconos, `/health` y `/ready`. Sólo en desarrollo, también `/almacen`, `/docs` y `/redoc` |
| Cualquier otro nombre | Sólo `/health` y `/ready` |

- **Lo que no está en la tabla responde 404 en todas partes**, con la envoltura de siempre. Una ruta nueva sin clasificar no funciona ni en desarrollo, y una prueba falla nombrándola (AC-43.4). Esa prueba recorre las rutas de la aplicación **y los archivos de la raíz del build**, que no son rutas. `panel.html` no se entrega por su nombre en ninguna dirección.
- **`/index.html` tiene que estar en la carta aunque nadie lo abra:** el worker lo precarga y, si recibe un 404, no se instala. Los comensales nuevos se quedarían sin menú sin conexión, y nada lo avisaría (comprobado: 0 workers con el 404, 1 activo sin él).
- **El nombre se compara exacto**, en minúsculas y sin el puerto. Vacío, con punto final o repetido cuenta como «otro»: uvicorn acepta una petición con dos `Host` (comprobado). `X-Forwarded-Host` no decide nada.
- **«Cualquier otro» necesita `/health`**: el *healthcheck* de Railway llega con [`Host: healthcheck.railway.app`](https://docs.railway.com/deployments/healthchecks).
- `/health` añade `sitio`: `carta`, `panel` o `null`, como hoy dice `borde`. Railway [no documenta](https://docs.railway.com/networking/public-networking/specs-and-limits) que conserve `Host`: staging lo confirma con esa respuesta antes de tocar producción.
- **El filtro no autentica a nadie.** El `Host` lo escribe quien pide. Las credenciales de cada audiencia siguen decidiendo quién entra.

### 3. El panel habla con la API de su propia dirección

`https://panel.carta.cooking/api/v1/admin/…`: mismo origen, sin CORS. No cambian ni el cliente HTTP, ni la línea `/admin/eventos/{rid}`, ni su cookie (`Strict`, con `Path`), ni el rechazo de la línea si `Sec-Fetch-Site` no es `same-origin`. Se comprobó: el canje del pase y la línea funcionan tal cual en el segundo nombre, y la cookie queda sólo en el panel.

**Un cambio sí hace falta.** Cualquier página del mismo sitio puede poner una cookie `carta_linea_panel` falsa para todo el dominio. Hoy el servidor se queda con la última del mismo nombre, que es la falsa, y Pedidos pierde la línea en ese navegador aunque vuelva a canjear (comprobado). El servidor pasa a probar las que lleguen con ese nombre y acepta la que valide (comprobado en una copia: la línea abre con la falsa puesta). Prueba 32 como mucho, porque cada una cuesta comprobar una firma. No deja fuera a la buena: el navegador manda primero las de ruta más larga ([RFC 6265 §5.4](https://www.rfc-editor.org/rfc/rfc6265#section-5.4)), que es la suya.

 La guarda de origen de `/p` y `/op` sigue exigiendo `https://{DOMINIO}`: una escritura desde el panel se rechaza.

El enlace `/staff/<slug>` que enseña el panel deja de salir de `window.location.origin` y lo da el servidor, desde `app/core/enlaces.py`.

### 4. Dos entradas en el build, y el panel sin *service worker*

> *Enmienda del 23 de diciembre de 2026 ([ADR-025](ADR-025-avisos-fuera-del-panel.md) §2), que se construye con T-4.60, después de la mudanza:* serán **tres** entradas (la de la página de avisos), y el panel registrará **sólo** el *service worker* de avisos, que no contesta páginas ni guarda nada; al arrancar quita cualquier otro, con sus cachés. T-4.40 se construye como está escrita abajo.

- `index.html` (comensal y personal) y `panel.html` (panel) salen del mismo build de Vite. Un prototipo fuera del repositorio lo construyó: la carga inicial de la carta pasa de 114.4 a 117.8 KB gzip y la del panel baja de 114.4 a 63.1 KB; la precarga no trae nada del panel.
- El panel conserva el prefijo `/admin/…`: la dirección nueva es la vieja con otro nombre delante.
- **Los trozos y el CSS del panel salen de `/panel-assets/`, no de `/assets/`** (revisión de la mudanza, 23 de diciembre de 2026). Tras una marcha atrás, la dirección del panel sirve la carta de antes con su worker, que contesta `/assets/` desde una caché que cualquier script de esa carta puede escribir: al volver a avanzar, la primera carga del panel ejecutaba lo sembrado y leía la sesión (reproducido en Chromium). `presupuesto.mjs` falla si el panel pide algo de `/assets/`. Las fuentes se quedan en `/fonts/`: no son código. Una tipografía sembrada sí se usa en la primera carga, pero no ejecuta nada.
- **El borde niega la carta en la dirección del panel** (regla `la-carta-no-en-el-panel`, Spec 005 §6.2; 23 de diciembre de 2026). El reparto de `app/core/sitios.py` se pierde al volver a una versión anterior; una regla de Cloudflare no. Cubre `/m`, `/staff`, `/api/v1/p/` y `/api/v1/op/`: **un prefijo nuevo que sirva contenido de la carta o del personal entra también en ella.**
- El panel no registra *service worker*, y al arrancar quita el que encuentre **con sus cachés** (`liberarServiceWorker`, que ya existe). Esa primera carga, con la red lenta, puede ser todavía la vieja: la sirve el worker que se va a quitar. Tras una marcha atrás aparece uno: la versión de antes lo instala también en la dirección del panel (comprobado, junto con su limpieza).
- **`/sw.js` en la dirección del panel es un worker de apagado que escribe el servidor** (`app/core/worker_de_apagado.js`; no sale del build). Si al volver a avanzar la red sigue lenta, el worker viejo contesta en cada visita con su propio documento y el código del panel, que lo quitaría, nunca corre: con un 404 en `/sw.js` se queda para siempre (comprobado en Chromium). El navegador sí busca `/sw.js` en cada visita. El nuevo toma su lugar, se da de baja, borra las cachés y recarga sus páginas, menos la que nació de un enlace de acceso por correo (`oobCode`): recargarla mandaba otra vez un código ya gastado y dejaba al dueño fuera (medido por T-4.41 con el build de v0.2.0); esa página sigue como está y la siguiente carga ya es la de hoy. En la carta, `/sw.js` sigue siendo el del build. Precisión de la revisión de T-4.39, 23 de diciembre de 2026.
- Con eso deja de aplicar parte de un pendiente de T-4.17: sin worker no hay copia del documento que, con la red lenta, deje al dueño sin cámara a los 3 s.

### 5. Cabeceras por dirección

| | Carta | Panel |
|---|---|---|
| `script-src` | `'self'` | `'self' https://apis.google.com` |
| `connect-src` | `'self'` y Sentry | `'self'`, Sentry, `identitytoolkit` y `securetoken` de Google |
| `frame-src` | `'none'` | `https://<proyecto>.firebaseapp.com` |
| `Permissions-Policy` | `camera=()` | `camera=(self)`, sólo en el documento |
| `Cross-Origin-Opener-Policy` | — | `same-origin-allow-popups` |
| Trusted Types | `require-trusted-types-for 'script'; trusted-types carta` | `require-trusted-types-for 'script'`, sin lista de nombres (punto 8) |

En las dos, `object-src 'none'` y `base-uri 'none'`. Lo demás queda como está. **Ante la duda, la política de la carta**, que es la más estrecha: la llevan cualquier otro nombre y el 500, que hoy sale por fuera del middleware con cabeceras fijas (`registrar_cabeceras_seguridad`) y pasa a elegirlas también por `Host`.

`same-origin-allow-popups` corta la referencia entre la ventana que abre el panel y el panel, y deja funcionar la de Google, que es el valor que [Google indica](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid) para sus ventanas. Se comprobaron las dos cosas en Chromium con un puente de Firebase simulado. Falta una cuenta real, en staging.

### 6. La mudanza: una redirección temporal, un mensaje y una limpieza

1. `carta.cooking/admin…` responde **302 con `no-store`** hacia la misma ruta y consulta del panel. No es 301 ni 308: el navegador los recuerda, y una marcha atrás dejaría a los dueños fuera. El destino es fijo; nada de la petición elige el dominio. Se arma con `raw_path` y `query_string` **sin decodificar** y sólo para GET y HEAD; el filtro, en cambio, decide con `scope["path"]`, lo mismo que ve el enrutador. Con la ruta decodificada, `/admin/a%3Fb%23c?oobCode=…` manda el código del enlace al fragmento, y un `%0d%0a` hace fallar a uvicorn con un 500 (comprobado con uvicorn 0.56.0). Con el worker de hoy instalado la redirección pasa, también con un enlace de correo ya enviado (comprobado).
2. `carta.cooking/api/v1/admin…` responde 410 `PANEL_EN_OTRA_DIRECCION`, con la dirección en el mensaje. **Lo da el filtro, no una ruta: no entra al contrato** (`/openapi.json`), y `scripts/probar_contrato.py` habla con la dirección del panel para `/api/v1/admin`. La pestaña vieja ya pinta el mensaje del servidor en Menú, Mesas y Personal (comprobado). Es la compatibilidad que pide el ADR-016: no opera, pero dice qué hacer. Pedidos es la excepción: sólo dice «Reintentando…». No le toca a ningún dueño, porque producción sigue en v0.2.0, que no trae esa pantalla (comprobado en la etiqueta); en staging se arregla recargando.
3. **Toda página de la carta vacía, al arrancar y cada vez que se vuelve a su pestaña (`visibilitychange`), la sesión que Firebase dejó en ese origen**, y las claves `carta.acceso.*`, `carta.admin.*` y `carta.alta.*`. Vacía el almacén en vez de borrar la base: el borrado se queda bloqueado mientras haya una pestaña vieja abierta (comprobado). Un script que lea en el mismo instante encuentra cero sesiones, porque IndexedDB atiende en orden. La limpieza se **pide** antes de montar la aplicación y no se espera: un IndexedDB colgado no puede dejar al comensal con la pantalla en blanco. Donde esa base no existe, no la crea.

   **Por qué también al volver.** La pestaña vieja de v0.2.0 lleva otro SDK de Firebase (`@firebase/auth` 1.13.9; hoy, 1.13.12). Al vaciarse el almacén vuelve sola al acceso de siempre, sin decir la dirección nueva. Si el dueño entra ahí con Google, la sesión queda **otra vez en la carta** mientras `carta.cooking` siga autorizado (comprobado con el build de v0.2.0; el regreso de Google, simulado). Ya dentro, el 410 le enseña la dirección nueva. El segundo vaciado la quita; queda un resto: un script que ya corra en una pestaña de la carta en segundo plano podría leerla antes. Se cierra al quitar `carta.cooking` de Firebase (punto 7). Con el enlace por correo no pasa: el enlace abre el panel nuevo.

Los puntos 1 y 3 se quedan sin fecha de retiro: un marcador no caduca y cuestan pocas líneas.

### 7. Firebase

Se añade la dirección del panel a los dominios autorizados de cada proyecto: el de staging al empezar, y el de producción la víspera de publicar, cuando la prueba en staging ya salió bien. `authDomain` no cambia: la ventana emergente devuelve el resultado por mensaje, como hoy. El dueño entra una vez más, porque la sesión es [«single host origin»](https://firebase.google.com/docs/auth/web/auth-state-persistence).

Otras dos listas nombran direcciones y hay que ampliarlas a la vez: **la llave de navegador de Firebase**, si está restringida por sitio web ([`example.com/*` no cubre subdominios](https://docs.cloud.google.com/docs/authentication/api-keys)), porque sin eso nadie entra; y **Allowed Domains de Sentry** en `carta-pwa` ([compara `Origin` o `Referer`](https://docs.sentry.io/concepts/data-management/filtering/)), porque sin eso los errores del panel se pierden y «cero avisos» sale en verde sin serlo.

**Una semana después de la mudanza se quita `carta.cooking` de la lista de Firebase**, cuando ya no haga falta poder volver atrás. Mientras siga ahí, alguien puede pedir un enlace de acceso para el correo del dueño que aterrice en la carta. Se quita en ese orden porque la versión anterior lo necesita.

### 8. Trusted Types: se informa mientras se prepara y se exige desde v0.3.0

- **Qué rompería hoy, medido con el build de hoy:** una sola cosa propia, `navigator.serviceWorker.register('/sw.js')`, que necesita una política `carta` que sólo acepte esa ruta. React, React Router, Workbox, los `import()`, el QR del aparato y el SDK de Sentry no dan ningún aviso, y con la política exigida el menú sigue abriendo sin red. Firebase y el cargador de Google traen las suyas (`firebase-js-sdk-policy`, `gapi#gapi` y `goog#html`).
- **La lista cerrada de nombres, sólo en la carta.** En el panel esos nombres los pone Google. En un teléfono, el SDK carga el código de Google al arrancar, aunque el dueño ya tenga sesión. Con la lista cerrada y `gapi#gapi` renombrada, el dueño lee «No pudimos conectar. Revisa tu conexión e inténtalo de nuevo.» con Google **y** el correo apagados, en cada carga. En esta prueba duró 30 s; en la lectura de seguridad independiente, 83. Sin lista, el panel abre en 0.4 s (comprobado con un Pixel 7 emulado).
- **Qué se pierde y por qué se acepta.** Sin lista, un script que ya corra dentro del panel puede crear su propia política y saltarse la regla. No es lo que esta regla detiene: ese script ya tiene la sesión. Lo que sí detiene, igual que con lista, es que un texto se convierta en código sin pasar por una política, que es lo que un comensal o un PDF podrían intentar. A cambio, un cambio de nombre en Google no deja a los dueños fuera.
- **Un fallo de hoy, con el mismo síntoma:** si el segundo archivo de Google no carga, el teléfono del dueño se queda igual 30 s, sin Trusted Types de por medio (comprobado). Darle el `popupRedirectResolver` sólo a `signInWithPopup`, y no al iniciar, quita los dos casos en la prueba: el panel abre en 0.4 s. Falta estudiar el regreso por redirección, que hoy usa el del inicio (`proveedor.ts`); va en la tarea de Trusted Types.
- **Orden:** en modo informe mientras se hace la tarea; exigido en staging al integrarla, para que la prueba de teléfonos de Calvin ya corra así; exigido en v0.3.0. Una variable, `TRUSTED_TYPES` (`exigir`, `informar` o `apagado`), permite bajar a `informar` sin desplegar código.
- **A quién informa:** a Sentry, por el evento `securitypolicyviolation`. **Tal como está la PWA, no llegaría ninguno:** `limpiarEvento` descarta todo lo que no traiga una excepción, y el SDK carga después de `load`. Van como una excepción propia; un escucha en la entrada guarda los que lleguen antes, con un tope de 10, y se descartan los que vengan de una extensión del navegador. Manda sólo la directiva, si bloqueó o informó, y el archivo con su línea. **Nunca `report-uri` ni `report-to`**: ese informe lo manda el navegador sin pasar por nosotros, y lleva la dirección completa, que en la mesa incluye su código. Tampoco `sample`, que trae el texto detenido (visto en la prueba). Como mucho un aviso por regla y carga de página.
- **Alcance:** es [Baseline desde febrero de 2026](https://developer.mozilla.org/en-US/docs/Web/API/Trusted_Types_API) (Chrome y Edge 83, Safari 26, Firefox 148). Un navegador anterior ignora la directiva.

### 9. Las cabeceras se comprueban contra lo desplegado

Un guion sin dependencias compara, en las dos direcciones y por tipo de respuesta, cada cabecera con **su propia tabla**: no importa `app/core/cabeceras.py`, porque un error compartido se aprobaría solo. También comprueba el reparto: la API del panel no contesta en la carta, ni la del comensal en el panel. Lo corre la maestra en staging y, si Calvin acepta el cambio de `deploy.yml` (tarjeta A20), el trabajo `humo` en producción. Falla y avisa; no deshace nada solo. **No puede quedar en verde sin correr:** se salta sólo con las etiquetas `v0.1.*` y `v0.2.*`, que son anteriores; con cualquier otra, si falta el guion, falla.

## Alternativas consideradas

| Alternativa | Por qué no |
|---|---|
| **Dejar el panel donde está**, con COOP y una CSP más estrecha | COOP corta la ventana, pero el script sigue en el mismo origen: lee IndexedDB y llama a la API |
| **Un segundo servicio en Railway** sólo para el panel | Daría además separación de procesos, que A3 no pide. Cuesta unos 1.8 USD al mes sólo de memoria [cálculo: ≈ 183 MB medidos en la API (04 §11, T-4.1) × [10 USD por GB-mes](https://docs.railway.com/pricing/plans)], y sobre todo dos despliegues y dos marchas atrás que pueden quedar en versiones distintas sobre la misma base. Es el plan B si Hobby no admite el segundo dominio |
| **Alojar el panel como sitio estático** (Cloudflare Pages) | Otro proveedor y otra canalización, y obliga a la fila siguiente |
| **El panel llama a la API de `carta.cooking`** | CORS con `Authorization` (una consulta previa por petición), abrir `Sec-Fetch-Site: same-site` en la línea y dejar la API del dueño en el host que se quiere aislar |
| **Otro dominio registrado** (no un subdominio) | Separaría también el *sitio*, y con él las cookies. Hoy ninguna cookie autentica al dueño, así que gana poco; cuesta un dominio más y una dirección que el dueño no reconoce. Se retoma si algún día una cookie basta para operar el panel |
| **`panel.staging.carta.cooking`** en staging | El certificado gratuito de Cloudflare [cubre sólo el primer nivel](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/limitations/) |
| **Repartir con reglas de Cloudflare** y no en la aplicación | El reparto quedaría fuera del repositorio y sin pruebas, y no viajaría a la variante de VM (ADR-012) |
| **Un solo `index.html` para las dos** | El panel seguiría intentando instalar el worker de la carta y cargando el código del comensal |
| **`Clear-Site-Data: "storage"`** para limpiar la sesión vieja | [Borra todo el origen](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Clear-Site-Data), también la orden que un comensal está armando |
| **Una versión de gracia** con la API del panel en las dos direcciones | Deja abierto justo lo que se quiere cerrar, para ahorrar un inicio de sesión |
| **Mover también `/staff`** | Fuera de A3. Cada aparato tendría que autorizarse otra vez y haría falta un tercer dominio. Lo pregunta la tarjeta A19; la tabla del punto 2 lo admite sin rediseño |

## Consecuencias

**Positivas:**
- Un script en la carta ya no alcanza la sesión, la ventana ni la cámara del dueño (comprobado).
- La carta deja de permitir código, marcos y conexiones de Google.
- Un solo despliegue y una sola marcha atrás, como hoy.

**Negativas y riesgos:**
- **Los dueños entran una vez más**, que es también el pretexto ideal para un engaño («entra aquí otra vez»): el aviso a los dueños dice qué no les pide Carta nunca. Además, un alta a medias se pierde: su avance vive en la pestaña.
- **Un `Host` cambiado por el camino deja todo en 404** salvo `/health`. Se detecta con `sitio` en staging y con la prueba de humo.
- **Se gasta el último dominio que Hobby admite** por servicio.
- **Cloudflare se configura por nombre de host.** El secreto del borde, la tasa y las excepciones tienen que nombrar también al panel **antes** de abrirlo; si no, el panel entero cuenta como un solo cliente.
- **El panel depende al arrancar, en teléfonos, de un código de Google que no controlamos.** Ya es así hoy. Sin lista de nombres, Trusted Types no lo empeora si Google renombra sus políticas; si Google escribiera texto como código sin ninguna política, sí lo bloquearía, y para eso está `TRUSTED_TYPES=informar`.
- **El panel puede caerse solo:** tiene su propio DNS, certificado, dominio en Railway y regla del borde. Los dos vigías de hoy sólo preguntan por la carta y staging. Se añade un monitor de `https://panel.carta.cooking/health` que exige `"sitio":"panel"`. HetrixTools admite [15 gratis](https://hetrixtools.com/pricing/uptime-monitor/) (consultado el 22 de diciembre de 2026) y la guía usa 2.

**Lo que no arregla** (spec §7): un texto malicioso guardado que llegue al panel; `/staff` y `/m`, que siguen compartiendo origen; cookies puestas desde la carta o desde otro subdominio que impidan abrir el panel en ese navegador; y un fallo del servidor, que sigue siendo un solo proceso.

**Marcha atrás:** el *Rollback* de Railway. La versión anterior contesta en las dos direcciones y la sesión del panel nuevo sigue valiendo. DNS, dominio y reglas se quedan: la versión anterior los ignora. Se comprobó con el código de `313c60d`; T-4.41 lo repite con la etiqueta v0.2.0, que tiene el mismo código propio en `admin/acceso`, `sw.ts` y `pwa/` pero otro SDK de Firebase.
- **Mientras dure, el aislamiento se pierde en el servidor.** La versión anterior sirve las tres áreas en las dos direcciones. Lo que impide que en `panel.carta.cooking` vuelva a haber una carta es el borde: la regla `la-carta-no-en-el-panel` contesta 403 antes de llegar a la aplicación, y sin carta en esa dirección no hay desde dónde sembrar. `carta.cooking/admin` vuelve a compartir origen con la carta, como hoy. Sin la regla, al volver a avanzar queda además una excepción: con la página a más de 3 s, sin red o con un error 5xx, el worker que quedó contesta la navegación con su `index.html` guardado, que un script de entonces pudo cambiar. `deploy/README.md` §4 dice qué hacer si se sospecha.
- **Sólo funciona mientras `carta.cooking` siga en los dominios autorizados de Firebase.** Si ya se quitó, hay que volver a añadirlo antes. El paso entra en `deploy/README.md` §4. **Y se quita otra vez** cuando la versión nueva lleve una semana: la separación regresa al avanzar (con la excepción de arriba); esa lista, no.
- **Los vigías miran `"sitio"`** (`deploy/railway/README.md`, sección L), que la versión anterior no dice: antes de volver se pausa el del panel y el de la carta regresa a `ok`.
- **Se ve en la siguiente carga**, porque lo que el navegador revalida (los dos documentos, `/sw.js` y los demás archivos de la raíz) sale con `ETag` y sin `Last-Modified`. La versión anterior mira la fecha aunque el `ETag` no coincida: con ella contestaba 304 para sus archivos, más viejos, y el navegador conservaba la página nueva (medido por T-4.41 en Chromium el 23 de diciembre de 2026, con `v0.2.0` construido un mes antes: con `/sw.js` y, después, también con `/` de la carta y `/admin` del panel; precisión de ese día).
- **Railway repone la imagen «y sus variables»** (`deploy/README.md` §4). Volver a un despliegue anterior a `DOMINIO_PANEL` puede quitarla, y la siguiente versión no arrancaría: se revisa después de cada *Rollback*.
- **Para retirar la dirección del todo:** primero el CNAME y el TXT, después el dominio en Railway y al final el nombre en Firebase. Al revés queda un CNAME que apunta a un dominio libre y que Firebase todavía acepta para entrar.

## Verificación

- Las tareas de la spec §9, cada una con su comando.
- Dos hosts del mismo sitio con HTTPS en Chromium. **No vale `localhost` contra `panel.localhost`** para lo que dependa del sitio: el navegador los trata como sitios distintos (`Sec-Fetch-Site: cross-site`, comprobado) y en producción son el mismo.
- En staging, con una cuenta de Google real y el iPhone de Calvin: ventana de Google, enlace por correo y pedidos en vivo. La cámara, con Chrome en un Android: Safari de iPhone [no trae activado](https://caniuse.com/mdn-api_barcodedetector) el lector de códigos, y ahí se comprueba que la pantalla lo diga.
