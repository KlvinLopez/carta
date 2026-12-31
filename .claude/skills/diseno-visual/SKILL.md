---
name: diseno-visual
description: Tokens, reglas y checklist del lenguaje visual de Carta ("The Digital Sommelier") para cualquier pantalla o componente del frontend. Úsala antes de escribir o revisar CSS/JSX en frontend/ o al evaluar una captura de pantalla de la app.
---

# /diseno-visual — The Digital Sommelier

La interfaz es el marco; la comida es el arte. Calidez de comedor fino con precisión digital. Fuente completa: `docs/Carta_Design_System.md` (con la tipografía corregida abajo) y el prototipo en `prototipo/` (`js/shared.jsx`, `carta-assets/colors_and_type.css`). Los componentes base ya viven en `frontend/src/compartido/componentes/` (`Boton`, `Chip`, `Tarjeta`, `HojaInferior`, `Avatar`) y el armazón de página en `frontend/src/compartido/pantalla/`: úsalos, no los reescribas.

## Tokens (`frontend/src/compartido/tokens.css`)

| Token | Valor | Uso |
|---|---|---|
| `--crema` | `#FEF9F1` | Fondo base. **Nunca blanco puro de fondo de página** |
| `--crema-baja` | `#F8F1E5` | Agrupaciones de contenido |
| `--superficie` | `#FFFFFF` | Tarjetas interactivas |
| `--vino` / `--vino-claro` | `#4F1728` / `#6B2D3E` | Primario; gradiente para el CTA principal |
| `--dorado` | `#B8860B` | Acento: destacados del chef, estados especiales. **Con mucha moderación** |
| `--carbon` | `#1A1A1A` | Texto principal. **Nunca `#000000`** |
| `--carbon-suave` | `#5B4A3D` | Texto secundario, etiquetas |
| `--radio` | `20px` mínimo; botones `9999px` | Todo contenedor |
| `--sombra` | `0 20px 40px rgba(29, 28, 23, 0.06)` | Sombra cálida, tintada |
| `--resorte` / `--resorte-suave` | rigidez 300, amortiguación 20, como `linear()` generado por `frontend/scripts/resorte.mjs` (T-4.11; el Bézier `cubic-bezier(0.22, 1.4, 0.36, 1)` / `(0.22, 1.2, 0.36, 1)` queda de respaldo con `@supports not`) | Toda animación de entrada y de toque. Sin librerías de animación (§Movimiento) |

## Tipografía

- **DM Serif Display** — títulos, nombres de platillo, cifras grandes. Archivos en `prototipo/carta-assets/fonts/` (ya corregidos: Regular es regular; la cursiva sólo donde se pide).
- **DM Sans** — cuerpo, interfaz, etiquetas. Precios en **DM Sans SemiBold**.
- Se sirven desde el propio dominio con `font-display: swap`; sin Google Fonts en producción.
- **DM Sans no trae cifras tabulares:** `font-variant-numeric: tabular-nums` no hace nada y un texto con cifras que cambian salta (medido en Chromium: «1:11» 20 px y «0:00» 37). Una cuenta atrás pone cada cifra en una caja de `1ch` (`comensal/orden/Reloj.tsx`), va con `aria-hidden` y el lector de pantalla recibe aparte los minutos; se calcula contra una hora, no restando de uno en uno. jsdom no mide: el ancho se comprueba en Chromium.

## Reglas

1. **No-line:** prohibido usar bordes de 1 px para separar secciones. Se separa con cambio de tono (`--crema` → `--crema-baja`), espacio en blanco y sombra.
2. **Hojas inferiores** (estilo iOS 17) para acciones y detalles; no modales centrados.
3. **Transición** scale-fade (0.96 → 1.0, opacidad 0 → 1, ~250 ms) o resorte. Sin deslizamientos estándar.
4. **Teléfono primero.** Diseña a 390 px; escritorio sólo para el panel del operador. Áreas táctiles ≥ 44 px. Sin desplazamiento horizontal de página.
5. **Contraste AA** en texto e íconos de acción. Texto secundario `--carbon-suave` sobre `--crema` cumple; no uses grises más claros.
6. **El dorado es raro.** Un destacado por pantalla como máximo.
7. **Estados:** cada lista tiene estado vacío con ilustración y una frase; cada acción tiene estado de carga y de error en el lenguaje de la marca ("No encontramos esta mesa. Pide al personal que te comparta el QR."). **«No pudimos…» sólo se dice si el servidor contestó que no** (T-4.142; `dijoQueNo` en el comensal, `sinRespuesta` en el personal). Sin respuesta quizá sí se hizo: se relee antes de hablar y, si no se ve, se dice «no sabemos si…» con qué hacer, y se quita solo cuando la pantalla lo enseña. Lo que se quita solo sube lo de abajo: la guarda de los 600 ms va en **cada** hoja donde se lee. Un interruptor en esa duda no enseña ninguno de los dos lados.
8. **Fotos:** proporción 4:3 en listas, 1:1 en miniaturas, `object-fit: cover`, carga diferida, *placeholder* con la ilustración de la categoría.
9. **Avatares** del grupo: círculos apilados con color estable por miembro, borde de 2 px `--crema` entre ellos (es la única excepción a no-line, porque separa figuras, no secciones).
10. **Sin estilos en línea** (`style={{…}}`): convención del proyecto para que todo lo visual viva en los módulos CSS (la CSP no restringe los estilos puestos por CSSOM, pero mezclar estilos en JSX rompe la trazabilidad de los tokens). Lo que varía (color del avatar, tamaño, tono) se expresa con clases del módulo CSS o atributos `data-*`.
11. **Chips tocables** miden 36 px visibles; el pseudo-elemento `::after` extiende el área táctil a 44 px sin engordar el chip. Un botón real siempre mide ≥ 44 px. Un enlace dentro de un párrafo mide un renglón: su área de 44 px va también en un `::after` (`TextoLegal.module.css`, T-4.115). Con **dos enlaces en el mismo párrafo** el primero crece hacia arriba y el último hacia abajo, y el botón de al lado queda por encima (`admin/textos/Textos.module.css`, T-4.117): con el área entera en los dos, tocar uno abría el otro.
12. **Lo fijo va en un portal** (como `HojaInferior`) o fuera de cualquier elemento animado con `transform`: un `transform` residual (`animation-fill-mode: both`) convierte al ancestro en bloque contenedor y una barra `position: fixed; bottom: 0` queda fuera del viewport. `.pantalla` anima con `backwards`; no lo cambies a `both`.
    El hueco que una barra deja en la página (`.espaciador`) lleva `overflow-anchor: none`, como todo lo que siga en el flujo cuando un esqueleto se vuelve contenido: Chromium lo toma de ancla y lo sigue hasta el final (T-4.121). Se mide con el dedo (CDP) y la respuesta retenida: paso «m» de `verificar-pwa.mjs`.
13. **Hojas y foco:** al abrir, foco al diálogo sólo si no está ya dentro (deps `[abierta]`, nunca la lambda `onCerrar`); el resto de la página `inert`; Tab circula dentro; al cerrar el foco vuelve al disparador. `HojaInferior` ya lo hace: no reimplementes hojas. En Safari un toque no le da el foco al botón: el que abre una hoja desde abajo de una pantalla larga se lo da antes (`focus({ preventScroll: true })`, `menu/PieDelMenu.tsx`), o al cerrarla la página salta al título (T-4.109).
14. **Dentro de una `Tarjeta` tocable** sí pueden ir chips o botones (es un `div role="button"`, no un `<button>`), pero un clic que nace en el control anidado no dispara la tarjeta. Nunca anides `<button>` dentro de `<button>`. Si la acción anidada importa (no es un adorno), usa dos botones hermanos en una `Tarjeta` sin `onClick`: para ARIA lo de dentro de un `role="button"` es presentación y un lector de pantalla puede no llegar (T-4.56).

15. **Nombre accesible (T-4.69):** contiene el texto que se ve en el control (WCAG 2.5.3): «Ver Guacamole», «Mesa 3, Libre». Un control sin texto a la vista no tiene esa exigencia. **Una tarjeta que se toca entera y trae más que su nombre** lleva un botón vacío que la cubre (`Tarjeta` con `accion`), con `aria-label` y `aria-describedby` apuntando a la descripción y el precio: un `role="button"` alrededor de todo los vuelve parte del nombre o los calla. Ese botón lleva `data-cubre`, para que la revisión de «a la vista» de `verificar-textos.mjs` mire debajo. Se comprueba en el árbol de accesibilidad de Chromium, no sólo con axe.
16. **Lo atenuado (agotado) se apaga por color y por la foto, nunca con `opacity` sobre el texto:** baja el contraste de AA sin que ningún token lo diga (`--carbon-suave` sí cumple).

17. **Letra grande y teléfono angosto (T-4.88).** Se mide a 320, 375 y 390 px con la letra del navegador al 100 % y al 200 % (sólo crece lo que va en `rem`: los espacios van en px). **Lo que se añada a un pie fijo va en su caja de avisos, que encoge y se recorre, y los botones no** (T-4.91, `AvisosDelPie`): sin tope, a 320 × 568 px y al 200 % saca de la pantalla el botón, y con uno que sólo cuida el botón tapa el platillo entero. Encima del pie quedan 96 px o más. Se mide también con el aviso de error puesto y con el teléfono de lado (844 × 390). **Una zona `aria-live` está en la pantalla antes que su contenido, en todas las ramas**: si «agotado» y «se puede pedir» pintan pies distintos, al pasar de uno a otro la zona nace con el texto dentro y puede no anunciarse. Es un solo pie, y vacío no se ve (`data-vacio`).
    - Una barra al pie cuya altura puede cambiar va `position: sticky`, no `fixed`: ocupa su sitio y nadie tiene que saber cuánto mide.
    - A un elemento flex con un rótulo no se le pone `min-width: var(--tactil)`: lo deja encogerse por debajo de su nombre. Sin `min-width` no baja de su palabra más larga; los 44 px van en `flex-basis`.
    - Lo que se reacomoda por falta de sitio usa `@container` con el corte en `rem`, que crece con la letra. El corte se mide: la tabla de las cuentas ya se salía a 375 px con la letra normal.
    - En un `.module.css` no escribas `:is(a, b)` con elementos: `movimiento.test.ts` parte los selectores por las comas y lo pone en rojo.
    - (T-4.90) Ya son contenedores el `main` del panel y el contenido de `HojaInferior`: dentro, `Boton` parte su rótulo con la letra grande. `Pantalla` no lo es a propósito: el contenedor atraparía las barras `fixed` del comensal. (T-4.126) La app del personal tampoco lo es: una tarjeta suya con un botón de rótulo largo se declara contenedor (`container-type: inline-size`), o se sale («Mandar una de prueba», 113 px a 320 px al 200 %). **Una tarjeta que cambia de botones se mide en cada estado**: `verificar-letra` medía sólo el de «Activar avisos».
    - (T-4.90) Un título grande va con `min(Nrem, Mvw)` para que una palabra larga no se parta; la pista de un campo también se lee entera (se mide con la letra de `::placeholder`). Una pantalla u hoja nueva del panel entra en `verificar-letra.mjs`; una del comensal, en `letra-comensal.mjs`; una del personal, en `letra-personal.mjs`.
    - (T-4.130) `body` va en `1rem` y ningún texto se declara en px. `verificar-letra.mjs` se pone en rojo si un texto a la vista no crece al menos un cuarto del 100 % al 200 %; lo que no debe crecer va en su lista `NO_CRECEN` con el motivo (hoy, las iniciales de un círculo fijo: `min(Nrem, Mpx)`). Ojo con un tope en `vw`: si gana ya a 390 px, ahí deja de crecer. Una pantalla u hoja nueva del personal entra en `letra-personal.mjs`. Qué ajustes de letra de un teléfono le llegan a Carta, medido: `docs/research/2026-12-29-letra-grande-en-telefonos.md`.
    - (T-4.92) Una caja que desplaza recorta el anillo de foco, el de selección y la sombra de los botones: se hace llegar a los bordes (margen negativo y el mismo relleno dentro), como `HojaInferior`. Lo pegado al pie de una hoja cubre el relleno que le queda debajo.
    - (T-4.92) Una fila de concepto e importe, o de nombre y botón, que no cabe con la letra grande envuelve dentro de un `@container`; un avatar junto a un título largo sube encima, o el título queda en una columna de ocho renglones.
    - (T-4.90) El rótulo de un botón o enlace con relleno a los lados deja 8 px o más a cada lado: en la curva de la píldora, menos se ve tocando.
    - La prueba es `node frontend/scripts/verificar-letra.mjs`: compara las cajas de los textos entre sí; el `scrollWidth` de la página no ve dos rótulos encimados.

18. **Fijo al pie dentro del panel (T-4.128).** En un teléfono la navegación del panel ocupa el pie: lo que se pegue abajo (`position: sticky`) suma `var(--pie-fijo, 0px)`, que pone `admin/pedidos/useAltoDeLaBarra.ts` midiendo la barra. Se mira en una captura a 390 px: jsdom no lo ve. Comprueba con `capturas-franja.mjs` que «Atender» queda dentro de la ventana.

19. **En una lista de tarjetas, un botón fijo (`sticky`) va sólo en la primera (T-4.154).** En las demás, cuando la tarjeta apenas asoma, el botón se pega a su techo y le tapa el título. Se ve en una captura `fullPage`; jsdom no lo ve.

Un título o una frase que lleva un nombre que escribe alguien (restaurante, persona) se prueba a 320 px con una palabra larga sin espacios: dentro de un `flex` hacen falta `min-width: 0` y `overflow-wrap: anywhere` (T-4.48: el título de una hoja sacaba la «×»). En una hoja, un título larguísimo deja sin sitio al contenido: `HojaInferior` tiene `tituloRecortado` (3 líneas a la vista). El peor caso es el máximo de letras con la más ancha (`'W'.repeat(200)`): con palabras largas de ancho normal la comprobación pasaba sin el arreglo. Y una frase con un nombre no supone su género: «{nombre} está de baja», no «dada de baja».

**El nombre de una persona en una columna angosta** (T-4.147, `mesa/Gente.module.css`), medido en Chromium a 320 px con la letra al 200 %:

- Un botón con `width: min-content` va en `display: flex; flex-direction: column`. En `grid`, con un hijo que recorta (`overflow: hidden`), se queda en su `min-width` y parte la palabra.
- Un nombre no se recorta con `-webkit-line-clamp`: si la última palabra llena la caja, el «…» se pinta fuera de ella. Son 24 letras a lo más: se lee entero, en los renglones que ocupe.

## Una página del comensal (T-4.147)

- Es `comensal/mesa/Pagina.tsx`: su propio `<main>`, el encabezado con `data-salida` fuera de lo que se desliza, lo que se desliza y, si hay, el pie (`<PieDePagina>`). El menú de debajo se queda montado e inerte.
- Es una dirección: la abre `usePaginas`, la cierran la flecha y «atrás», y recargar la vuelve a enseñar. La flecha **regresa** a lo que ya estaba en el historial; no lo apila otra vez.
- Lo que llega solo y mueve la página llama a `useSeMueveSola(clave)`. El pie cuenta: al aparecer tapa lo que había ahí.
- **La clave es `undefined` mientras lo que vigila no está a la vista** (T-4.148): sin orden todavía la frase del pie valía `''`, y pasar de ahí a `undefined` detenía 600 ms la página sin mover nada; se comía «No voy a pedir» tras un fallo.
- **Una zona que se anuncia (`role="status"`) no lleva `aria-label`** (T-4.152): en un iPhone queda como un solo elemento sin nada dentro. jsdom, axe y las capturas no lo ven; se lee en el árbol de iOS (`telefono.fuente()`, `arbol-*.xml` de los guiones de iPhone). Un `section` con nombre sí enseña lo suyo.
- **Un botón que se apaga mientras algo va en camino pierde el foco**: `comensal/orden/useFocoQueVuelve.ts` se lo devuelve.
- **Un botón invisible que cubre su renglón lleva `data-cubre`**, o `verificar-textos` da por tapado lo de debajo.
- El teclado y el fondo que no se mueve son los de las hojas (`compartido/teclado.ts`, `compartido/componentes/detenerLaPagina.ts`): no se escriben otra vez.
- **Un tachado lo hereda todo lo de dentro de una rejilla o un flex**, también un `inline-block` (ahí se vuelve bloque): se tacha el texto del platillo, nunca el renglón, o «no se cobra» sale tachado (T-4.152).
- **Que algo baje sólo cuando una palabra no cabe a su lado** (T-4.152, el precio): `flex-wrap`, el texto con `flex: 1 1 0` sin `min-width: 0` y `overflow-wrap: break-word` (con `anywhere` el ancho mínimo es una letra y nunca «no cabe»); `max-width: 100%` parte la que no cabe ni sola.

## Detrás de una hoja, nada se mueve (T-4.107)

- La página se detiene con `overflow: hidden` en `<html>` (`HojaInferior`), no en `body`: `html` ya fija `overflow-x` y el de `body` no llega a la ventana.
- Lo que la hoja le pone a la página (desplazamiento, `inert`) se cuenta entre todas las hojas y se quita con la última. Al esconder la barra de una computadora se le deja el hueco (`padding-right`), o todo salta de lado.
- iOS desplaza la ventana para enseñar el campo que se enfoca aunque la página esté detenida, y no la regresa. `HojaInferior` la repone al soltar la última hoja, sólo si hubo un campo y la ruta no cambió: lo que la pantalla quiera mover al cerrar va en un efecto suyo, que corre después.
- Un aviso que aparece bajo un campo mientras se escribe llama a `scrollIntoView({ block: 'nearest' })`: el teclado sólo coloca el campo al enfocarlo.
- **Lo que llega de la red a una hoja con el teclado abierto empuja el botón detrás de él** (T-4.114): `compartido/teclado.ts` mide al enfocar, no al crecer la hoja. Quien lo pinta despacha un `focusin` en el campo para que vuelva a medir, y el botón ignora 600 ms el toque que ya iba en camino. Se prueba con la respuesta retenida y tres cifras escritas.
- **Una hoja está pegada abajo** (T-4.151): mientras crece, sólo lo que sale **debajo** de un renglón lo mueve; con la letra grande ya no crece, se desplaza, y entonces lo que sale **encima** (un aviso de fallo) también corre los renglones. La clave de los 600 ms de una hoja (`useEnfriamientoTrasCambio` + `frenarToques`; `HojaInferior` no trae guarda) lleva las dos cosas; una prueba que reintenta justo al salir el aviso espera los 600 ms.
- **El nombre de un botón que sale de su contenido va en un solo texto** (T-4.151): «Tú» a la vista y «, Ana. Cambiar mi nombre» en otro hijo se leían «Tú , Ana» en Chromium (un hijo en bloque o posicionado mete un espacio) y jsdom no lo ve. Lo visible va `aria-hidden` y el nombre entero en el texto para lectores; la descripción, fuera del botón.
- **Un enlace dentro de un renglón** no puede medir 44 px sin separar los renglones: su área la pone `.amplio` (`TextoLegal.module.css`) o, donde esa pisaría lo que se toca encima, un `::after` absoluto con el relleno en 0 (`Textos.module.css`): juntas se suman. Se mide con `elementFromPoint`. Y lo de fuera de una hoja a medio escribir abre en otra pestaña: volver no pierde lo escrito.
- (T-4.124) **Si el contenido de una hoja se sustituye por otro, decide dónde queda el desplazamiento:** el navegador conserva el de antes y lo nuevo queda arriba, fuera de la vista. Con el teclado abierto la persona baja hasta el botón que queda tapado. «Mi mesa» la regresa arriba una vez, al salir la ronda, antes de pintar y nunca con el dedo apretado. jsdom no desliza: la prueba pone `scrollTop` a mano (`orden-ronda-arriba.test.tsx`). **Lo mismo al cambiar de paso dentro de una ruta** (T-4.115): algo que alarga la lista (un aviso al pie) deja el teclado del PIN fuera de la pantalla. Con tres nombres no se ve: se mide con doce.
- Se prueba arrastrando de verdad (`Input.dispatchTouchEvent`, con el dedo quieto antes de levantarlo para que no haya inercia): leer `style.overflow` salía verde con el fallo.

## Lo que flota arriba no tapa la salida (T-4.156)

- La salida de una pantalla (la flecha del platillo, «Mi mesa») lleva `data-salida`, y los avisos de arriba van en `comensal/llave/PilaDeAvisos.tsx`, que los pone debajo de ella. Cuenta sólo la de la pantalla de encima, el último `<main>`: la del menú que quedó bajo un platillo sin salida no se ve. Se mide en el navegador porque el encabezado se parte en dos con la letra grande: un desplazamiento fijo no sirve. Lo mismo vale para una pantalla nueva con avisos.
- **Lo que se quita de encima no deja un botón bajo el dedo que lo quitó** (T-4.147): el segundo toque de un doble toque en «Está bien» pagaba la cuenta de otra persona, que estaba debajo. El hueco que deja no recibe toques 600 ms, y se anota en `window`, porque al irse la última tarjeta ya no hay pila. **Sólo el hueco, no la pantalla entera:** abrir un platillo también quita o mueve los avisos, y el toque en «Agregar» se perdía. Lo mismo vale para lo que flote y se cierre solo.
- **Donde alguien paga o enseña un total, los avisos esperan** (`enEspera`): no se tapan ni se pierden, salen al volver.
- Un aviso que aparece o se mueve ignora el toque 600 ms; una prueba que toca uno recién puesto espera (`pasaElFrenoDelAviso`), y un guion de navegador o de teléfono, también.
- Que algo esté a la vista no dice que reciba el toque: se mide con `elementFromPoint` en el centro del control, y su control le quita la regla para verlo caer.

## El teclado del teléfono (T-4.104)

Abrirlo no encoge la página, sólo `visualViewport`. **Las hojas ya lo resuelven** (`compartido/teclado.ts`, el único sitio que lo lee): un campo dentro de `HojaInferior` no necesita nada.

- Lo tapado abajo es `innerHeight - offsetTop - height`, nunca `innerHeight - height`: Chrome de Android recorre la vista (`offsetTop` > 0) en vez de dejar algo debajo. `height` ya descuenta la barra flotante de Safari (medido, T-4.100).
- El botón que se toca después de escribir lleva `data-junto-al-campo`: se deja a la vista con el campo. **Sólo él** (T-4.114): si todo cabe, marcar algo más no mueve nada, y si no cabe le quita su sitio al botón (con la letra al 130 % y el error marcado, 43 px cortados).
- Nada se mueve con el dedo apretado: al tocar un botón el campo pierde el foco, el teclado baja entre el `mousedown` y el `click` y el toque se perdería.
- **Lo que mide justo después de cambiar un estilo** quita la transición (`transition-property: none` dentro de `prefers-reduced-motion`): el 1 ms de `base.css` basta para medir lo de antes.
- Un campo de texto lleva letra ≥ 16 px: con menos, iOS hace zoom y con zoom no se recoloca nada.
- Se mira también con la letra al 200 % y girado. Un campo fuera de una hoja no está cubierto.

## Movimiento

Las cifras salen del prototipo (`prototipo/Prototipo Carta.html` líneas 37–41 y `prototipo/js/shared.jsx`). La maestra comparó el 15 de diciembre de 2026 el prototipo con `frontend/src/` y con tres videos de microinteracciones y principios de animación (`docs/research/2026-12-15-herramientas-y-stack.md`). La tarea que lo aplica es T-4.11.

### Reglas

15. **Duración.** En la interfaz, nada pasa de 300 ms:
    - el toque, 120 ms;
    - la pantalla que entra, 250 ms;
    - la hoja que sube, 320 ms (la única excepción).
    Lo que sale va más rápido que lo que entra. La celebración (confeti) dura hasta 1.7 s, pero sólo una vez por hito y nunca tapa un control.
16. **Respuesta en menos de 400 ms.** Todo toque se ve de inmediato (`:active` con escala 0.96), aunque el servidor no haya contestado. La espera se dice con el estado de carga, no con una animación más larga.
17. **Menos movimiento donde más se usa.**
    - El personal toca la misma pantalla cientos de veces por turno. Lleva el toque, el cambio de estado y la alerta, nada más.
    - El comensal usa la app una vez por visita. Ahí caben el número que rebota, la palomita y la celebración en los hitos.
    - El panel del dueño se queda en lo compartido.
18. **Una cosa a la vez.** Una sola animación llama la vista en cada pantalla. Dos elementos que rebotan juntos se anulan.
19. **Sólo `transform` y `opacity`**, más `filter` con medida. Nunca animes `width`, `height`, `top` ni `left`: mueven el layout y bajan de 60 fps en un Android de gama media. Una barra de avance se anima con `transform: scaleX()`.
20. **Sin JS de animación.** Se hace con `@keyframes`, `transition`, `@starting-style` y los tokens `--resorte`. No uses Motion, framer-motion, GSAP, Lottie ni Rive: cuestan bundle (250 KB) y el CSS cubre todo el catálogo. `<ViewTransition>` de React 19 queda para la siguiente fase.
21. **`prefers-reduced-motion`.** `base.css` ya deja toda animación en 1 ms. Además:
    - con esa preferencia el confeti no se monta;
    - un error no se dice sólo con la sacudida, también con texto y color;
    - nada se comunica únicamente con movimiento.
22. **Bucles infinitos** sólo para dos casos: lo que pide atención (la llamada al mesero) y lo que espera (cargando). Nunca en un control que se toca. El clic de Playwright espera a que el elemento esté quieto, y un `transform` infinito lo cuelga. Los guiones de `frontend/scripts/` abren el navegador con `reducedMotion: 'reduce'`, salvo el que graba el movimiento.

### Cómo se escribe (lecciones de T-4.11)

- **Componentes, no CSS suelto:** `Rebota`, `Rotulo`, `Palomita`, `Sacudida` y `Celebracion` (`compartido/componentes/`). Animan sólo ante un **cambio** (`useCambios`), nunca al pintar por primera vez ni al reabrir una hoja. Algo que se desmonta y vuelve (la barra «Mi orden» no existe en el detalle) recibe una `memoria` desde arriba.
- **Un cambio de rótulo es el mismo botón con otro texto.** Dos botones que se alternan en el JSX son dos montajes y no animan; si el botón conserva el foco, pásalo a donde el cambio se anuncia (`data-alterna`).
- **Sin estilos en línea ni azar:** el confeti varía por `data-*` y clases (6 colores × 5 salidas), de modo que dos corridas se ven igual.
- **`capturas-movimiento.mjs` es la prueba de verdad** (jsdom no anima): corre con la CPU a 1/4 y cuenta una tarea larga sólo si se traslapa con la animación ya en marcha. Una animación nueva entra a su lista y a `PROPIEDADES_OK` sólo si mueve `transform` u `opacity`. `movimiento.test.ts` vigila los `.css` (layout en `@keyframes`, > 300 ms, bucles).
- **Lo que se recrea al cambiar no recibe el clic:** lleva `pointer-events: none` (`Rebota`, `Rotulo`). Con ratón, si el nodo apretado se recrea antes de soltar, el navegador no manda el `click` y el botón no responde; con el dedo sí llega (medido en Chromium el 25 de diciembre). Lo vigila el paso N de `verificar-personal.mjs`.
- **Un adorno con `transform` se pinta encima del botón que cubre y se traga el toque** (T-4.83, la flecha de «Agotado»): lleva `pointer-events: none`, y va en el renglón del texto, no a un lado, donde le quita ancho.
- **Dentro de un control se anima el control o nada:** un bucle en un hijo decorativo (`::after` del anillo, el punto de la onda) está bien; en el control mismo, no (regla 22).

### Catálogo

| Microinteracción | Dónde | Cómo | Fuente | Estado |
|---|---|---|---|---|
| Toque que se hunde | `Boton`, `Chip`, `Tarjeta`, cerrar de `HojaInferior` | `:active` → `scale(0.96)`, 120 ms, `--resorte` | prototipo `pressFx` | Existe |
| Pantalla que entra | `.pantalla` | escala 0.96 → 1 y opacidad 0 → 1, 250 ms (`pantalla-entra`) | prototipo `screenIn` | Existe |
| Hoja que sube | `HojaInferior` | `sube` 320 ms | prototipo `sheetUp` | Existe |
| Esqueleto con brillo | entrada, menú, platillo | `brillo` | prototipo `shimmerMove` | Existe. T-4.11: el paso del esqueleto al contenido es un fundido de 200 ms (`<Pantalla llega>`, Menú y Bienvenida) |
| Número que rebota | barra «Mi orden · N · $», «N de M listos», número de ronda | `popIn` **300 ms** (el prototipo dice 380: la regla 15 manda), `cubic-bezier(0.22, 1.6, 0.36, 1)`, al cambiar el valor. `compartido/componentes/Rebota` | prototipo `pop-in`, video «Number pop-in» | Hecha (T-4.11); en la barra «Mi orden» y «N de M listos» |
| Palomita de éxito | «Confirmar mi orden», «validó tu pago», «Sí, cobré» | trazo SVG con `stroke-dashoffset`, 300 ms (`Palomita`) | video «Success check» | Hecha (T-4.11): «Tu orden está confirmada», «validó tu pago», «Pagada» del personal (sólo al cambiar) |
| Sacudida de error | PIN incorrecto, código de aparato inválido | `translateX` ±6 px, 3 ciclos, ≤ 300 ms; con movimiento reducido sólo texto y color (`Sacudida`) | video «Error state shake» | Hecha (T-4.11) en el PIN del personal; el código de aparato lo escribe el dueño en el panel y queda para cuando se toque ese panel |
| Cambio de rótulo | «Confirmar mi orden» ↔ «Deshacer confirmación»; «Atender» → «Servida» | entra con fundido y 4 px de desplazamiento vertical, 200 ms (`Rotulo`; el mismo botón con otro texto: dos botones distintos que se alternan no animan) | video «Text state swaps» | Hecha (T-4.11), sin la salida del rótulo viejo |
| Aviso «Agregado a tu orden» | detalle del platillo | entra con resorte y sale en 150 ms, a los 2.2 s | video «Toast» | Hecha (T-4.11) |
| Celebración | ronda «Servida» y «<nombre> validó tu pago» | confeti CSS, ≤ 34 piezas en los colores de la marca, una vez por hito; nunca en el personal ni con movimiento reducido. El prototipo también lo lanza cuando «el mesero viene», pero ese estado no existe en la v1. `Celebracion` sólo celebra lo que llega **después** de que la pantalla tuvo datos | prototipo `Confetti` | Hecha (T-4.11) |
| Anillo que late | junto a «Mesero avisado · otra llamada en N s», no sobre el botón | `ringPulse` 1.3 s mientras corre la espera (regla 22) | prototipo `ringPulse` | Hecha (T-4.11) |
| Alerta de mesa | punto de estado de la mesa con llamada, lista del personal | `ripple` 1.2 s, sólo en un punto de esa mesa: la tarjeta que se toca no lleva bucle (T-4.11 quitó `latir`) | prototipo `ripple` | Hecha (T-4.11) |
| «En preparación» | ronda en cocina, vista del comensal | brillo indeterminado. Sin porcentaje ni barra que «avanza»: no hay dato de avance real | prototipo `cookFill`, ajustado | Hecha (T-4.11) |

Fuera de la v1: `floaty` y la retícula del escáner (`reticlePulse`), porque son del 3D y de un escáner propio (ADR-011), y el punto que late en las mesas «Activa» (regla 17).

## Checklist antes de dar por terminada una pantalla

- [ ] Fondo `--crema`; ningún `#000` ni `#fff` como fondo de página
- [ ] DM Serif Display en títulos, DM Sans en el resto, precios SemiBold
- [ ] Ningún `border: 1px solid` separando secciones
- [ ] Ningún `style={{` en el JSX (`grep -rn "style={{" frontend/src` vacío)
- [ ] Texto sobre su fondo ≥ 4.5:1 (`esqueleto.test.ts` vigila los pares de los tokens; un color nuevo entra con su par)
- [ ] Ningún `position: fixed` dentro de `.pantalla`: barras al pie en un portal
- [ ] Radios ≥ 20 px; botones píldora
- [ ] Sombra cálida, no negra
- [ ] Estados vacío, cargando y error
- [ ] Movimiento: ≤ 300 ms, sólo `transform`/`opacity`, ningún bucle en un control que se toca y la pantalla probada con `prefers-reduced-motion: reduce` (§Movimiento)
- [ ] Probada a 390 px de ancho; áreas táctiles ≥ 44 px
- [ ] Contraste AA verificado (`axe` o Lighthouse accesibilidad ≥ 90)
- [ ] Captura de pantalla adjunta al PR

## Verificación

`npm --prefix frontend run build && node frontend/scripts/presupuesto.mjs` y Lighthouse móvil (rendimiento ≥ 85, accesibilidad ≥ 90) contra staging.

## Lecciones del panel del operador (T-1.10)

- Un `<Navigate replace>` y un `navigate()` propio disparados por el mismo cambio de estado se pisan (carrera: el árbol quedó vacío sólo cuando otra prueba corría antes). Deja que la redirección declarativa haga todo.
- Un estado de carga dentro de una pantalla que ya es `<main>` no usa `Cargando` (`<main>` anidado): usa el bloque `.centrado` con `role="status"`.
- Una pantalla que espera el primer estado de sesión no renderiza hasta que el proveedor emite: en pruebas, `await` la suscripción y emite (`iniciar`) antes de buscar elementos.
- Una sonda de pruebas que pinte la ruta (`useLocation`) no usa `<output>`: tiene rol `status` y rompe `getByRole('status')`; usa un `<span data-testid>`.
- Si el proveedor simulado completa el enlace y emite la sesión por su cuenta, no llames después a `iniciar(prov, null)`: su `emitir(null)` pisa la sesión recién llegada.
- Un guardia de presupuesto se prueba contra un `dist/` falso (`PRESUPUESTO_DIST`), no con una mutación manual: que la regex del código no vea una forma de import no basta, lo que vale es lo que acaba en el bundle inicial.

## Lecciones del asistente de alta (T-1.11)

- Pruebas de sondeo en vitest: `vi.useFakeTimers({ shouldAdvanceTime: true })` y `userEvent.setup({ advanceTimers: vi.advanceTimersByTime })`; sin `shouldAdvanceTime` los `findBy*` de Testing Library se cuelgan (no detecta los temporizadores falsos de vitest). Deja ±500 ms de margen en los límites de 3 s.
- Un hook de sondeo que conserva el último estado terminal (`fallido`) debe poder reiniciarse con la fila nueva (`reiniciar(nueva)`): sólo repetir el efecto dejaba la pantalla de error tras «Reintentar».
- Un `label` + `aria-label` con el mismo texto vuelve ambiguo `getByLabelText`: consulta por `getByRole('textbox' | 'spinbutton', { name })`.
- Capturas del asistente: página temporal de Vite fuera del repo (`captura.html` + `captura.tsx` con el servicio simulado), Playwright a 2x, y borrar el arnés antes del commit.

## Lecciones de la pantalla Menú (T-1.12)

- `npm run contrato` redirige stdout: si la app registra una línea de log al importarse (falta `frontend/dist`), `openapi.json` queda con basura y vitest dice «Failed to parse JSON». Déjalo con `tail -n 1` o corre el contrato tras `npm run build`. Y `tsc --noEmit -p .` no ve las pruebas: la puerta es `npm run build` (`tsc -b`).
- Los tipos de `openapi-typescript` marcan como obligatorios los campos con valor por defecto (`PlatilloCrear.disponible`…): define el tipo de entrada con `Omit` + `Partial`.
- `userEvent.upload` (v14) filtra por `accept` y el tercer argumento no son opciones: para un archivo «prohibido» usa `fireEvent.change` con `files`.
- Un encabezado de categoría con contador dentro tiene el nombre «Tacos3»: consulta con `name: /^Tacos/`. Reordenar mueve nodos del DOM y quita el foco: devuélvelo en un `useLayoutEffect`.
- Un fetch de prueba que responde lo mismo a cualquier ruta rompe al aparecer una pantalla que pide otras listas: enruta por `url.pathname`.
- **La puerta se lee por código de salida, no por el resumen.** `vitest` puede mostrar «342 passed» y salir con 1 por un «Unhandled Error» (una excepción fuera de toda prueba, p. ej. un `fetch` simulado que responde lo mismo a cualquier ruta). Corre `npx vitest run; echo $?` sin tubería ni `grep`; la CI (job `frontend`) hace lo mismo. Una prueba que sobreescribe el mock (`entrar()` pisa `pedir.mockImplementation`) puede volverse vacía: comprueba que falla quitando la corrección.

## Lecciones de Mesas, Personal y Ajustes (T-1.13)

- `userEvent.setup()` instala su propio `navigator.clipboard`: el stub de la prueba (`Object.defineProperty(navigator, 'clipboard', …)`) va **después** de `setup()`, o «Copiar» nunca falla en la prueba.
- Corre vitest siempre desde `frontend/` (desde `src/` no encuentra `vite.config.ts` y da «window is not defined»), y no dejes un `node_modules` en `src/`.
- Escritura optimista con reversión (activo del personal): el elemento cambia de lista al instante, así que una prueba de «doble envío» debe buscarlo en la vista nueva, con sus botones apagados (`ocupada`), no en la de origen.
- Regeneraciones concurrentes: turno por mesa (`useMesas`); la respuesta de un turno viejo se descarta aunque llegue después, y mientras haya una en curso no se muestra ningún QR ni se permite el PDF.
- Un formulario en hoja inferior necesita `padding` de ≥ 4 px: el halo de foco se recorta contra el borde de la hoja.
- Las pantallas de gestión comparten `admin/gestion/` (`useLista`, `mensajes`, `LimiteGestion`, `CopiarEnlace`, `utilesContrato` sólo para pruebas): úsalo en la siguiente (categorías, pedidos) en vez de copiar.
- **Revisión de T-1.13:** la URL de una mesa (`/m/<codigo>`) es una credencial, nunca un «enlace público»: no se muestra ni se copia fuera de Mesas. Un `<a href="/admin/…">` recarga la SPA y tira el token en memoria: usa `<Link>`. `maxLength` del DOM cuenta UTF-16 y el servidor puntos de código: valida con `[...texto].length`. Un PIN no se normaliza (NFKC lo «arreglaba» en silencio): se rechaza, y sólo se conserva tras un error si el servidor no aplicó nada (503, 408, red). La sombra flotante de un botón dentro de una hoja se recorta contra su borde y dibuja una banda: sin sombra en las hojas. Las pruebas que pintan cientos de filas esperan el estado final con `timeout` explícito (bajo carga el plazo por defecto no alcanza).

## Lecciones de la entrada del comensal (T-2.4)

- El comensal no usa `crearCliente` (Bearer, renovación, el 304 es error): su cliente es `comensal/entrada/servicio.ts` con la cookie `HttpOnly` y `If-None-Match`. Lo que se pinta de un `200` se valida por forma: un HTML del borde no es una respuesta.
- Un alias o logo ajeno se pinta como texto de React (nunca `dangerouslySetInnerHTML`) y el logo sólo si es `https` sin credenciales y con `referrerPolicy="no-referrer"`; si no carga (CSP de `img-src`) cae a la inicial.
- `entrar` crea un miembro por llamada sin cookie: toda entrada pasa por una sola llamada en vuelo por código (StrictMode, doble toque). Contar puntos de código (`[...texto].length`), no `maxLength`, para el alias.
- Cuenta atrás con `setTimeout` encadenado y fake timers: avanzar de 1 s en 1 s, cada uno en su `act`; un solo salto de 3 s no re-renderiza entre ticks.
- Una pantalla de error debe distinguir «el servidor no me reconoce» (401 repetido = cookies bloqueadas) de «token vencido»: tope de reentradas, nunca un ciclo.
- Un trozo de área en el camino crítico (AC-01.1) se vigila con una prueba que lee sus imports (`entrada-aislamiento.test.ts`) además del presupuesto.

## Lecciones del menú del comensal (T-2.5)

- `base.css` no reinicia `input` ni `ul`: un campo sin `border: none` dibuja su borde del navegador (rompe no-line) y una lista flex deja la viñeta entre tarjetas (`list-style: none`). Se ven en la captura, no en las pruebas: revisa siempre las capturas a 390 px.
- Un mock que ignora el `AbortSignal` esconde los fallos de cancelación: el de `entrar` ahora lo respeta, y una prueba de «montar otra vez con el mismo código» sólo vale si falla al quitar la corrección (hay que dejar pasar un macrotask antes de soltar la respuesta). Mutación obligada.
- Las pruebas del menú cuentan platillos con `nombresEnLista()` (`section[id^="categoria-"] h3`): el Top 3 repite platillos y los `h3` de la hoja de filtros viven en un portal, así que `getAllByRole('heading', { level: 3 })` miente.
- Analítica del teléfono: sólo `{tipo, ocurrido_en}` (y `platillo_id` con `dish_view`); lo que se busca y los filtros elegidos no salen de ahí. Se prueba mirando el cuerpo que viaja, no el espía de la pantalla.
- Con `vi.useFakeTimers` el efecto de `menu_view` corre después de que aparece el título: espera `toHaveBeenCalledWith('menu_view')` antes de `mockClear()`.
- `npx vitest` desde la raíz del repositorio crea un `node_modules/` suelto (caché): córrelo siempre desde `frontend/`.
- Capturas con fotos de un dominio inventado: `pagina.route()` de Playwright sirve una imagen de relleno; sin eso todas caen a la ilustración y no se ve el diseño con foto.
- La trazabilidad estricta marca FALTA un criterio manual (AC-01.1, Lighthouse) hasta que exista `docs/piloto/ensayo.md` (T-4.9): es esperado, no un hueco de la tarea.

## Lecciones del detalle del platillo (T-2.6)

- Un botón con `white-space: nowrap` corta su rótulo al 200 % sin desbordar la página: `sinDesborde` en `capturas-comensal.mjs` mira también el `scrollWidth` de cada botón. Los CTA largos llevan `white-space: normal` y `height: auto`.
- Apaisado (844×390): la foto 4:3 se come la ventana; `@media (orientation: landscape) and (max-height: 520px)` la pone al lado del texto, y el selector `main.detalle` (elemento + clase) gana a `.pantalla` sin depender del orden del CSS.
- Una lista larga con `content-visibility: auto` no se puede restaurar desmontándola: al volver, `scrollTo(y)` y hasta la corrección con la tarjeta fallaban por cientos o miles de píxeles con 132 platillos (con 22 no se nota). El detalle es una capa `position: fixed` sobre el menú, que sigue montado (`inert` + `aria-hidden`); lo mide `scripts/posicion-comensal.mjs` en Chromium, porque jsdom no calcula alturas.
- Una prueba de «un solo `dish_view`» con StrictMode no basta: el guarda sólo se prueba cambiando la cola o el `:id` con el componente vivo (mutación obligada).
- Prueba de comportamiento de scroll o tamaños = navegador real (`frontend/scripts/`), con un menú de ≥ 120 platillos y la tolerancia dicha (±4 px); una prueba de jsdom con `scrollTo` simulado no puede ver estos fallos.
- Con el menú montado bajo una capa, `getByText` también ve el menú: en las pruebas se busca dentro de `.capa` y los roles ya excluyen lo `aria-hidden`.
- Una prueba que dispara `online` justo después de `findByRole` pierde el evento si el efecto del oyente no corrió: `await act(async () => {})` antes de dispararlo.
- Cuenta atrás visible: `setInterval` de 1 s (efecto sobre el vencimiento), no `setTimeout` encadenado por estado: con fake timers un solo `advanceTimersByTimeAsync(30_000)` sólo re-renderiza una vez (T-3.5, `useOrden`).
- Frontend en sesión nueva: `npm --prefix frontend ci` primero (no hay `node_modules`); la comprobación de tipos es `npx tsc -b` (`tsc --noEmit -p .` no revisa nada: el `tsconfig` raíz sólo tiene referencias); **no corras `prettier`**: no hay configuración y reformatea archivos enteros.
- (T-4.150) **Para que algo llegue a los lados, sal de la caja con el contenedor, no con el hijo:** un margen negativo en la foto pasaba jsdom y las capturas, y `verificar-letra.mjs` lo puso en rojo («sobresalen 20 px»). El margen negativo va en el `article` y el relleno vuelve en el texto.
- (T-4.150) **Lo que flota sobre la capa va fuera de lo que se anima** (`.contenido` anima `transform` con `both`: su hijo `fixed` se iría con él), y al final del documento si el orden del foco lo pide, aunque se vea arriba.

## Lo que aparece con el mismo toque (T-4.84)

- **Un aviso que nace al tocar «Guardar» o «Continuar» usa dos piezas de `admin/menu/`:** `useBotonesFijos` (el botón sigue debajo del dedo; el contenedor lleva `overflow-anchor: none`, o se compensa dos veces) y `useToquePegado` (600 ms sin responder tras aparecer, moverse o cambiar de efecto). Con el teclado no hay dedo que cuidar: el foco va a lo que apareció y `fijar()` no se llama, o el siguiente Enter cuenta como un toque.
- **«Lo vio» se decide con lo que estaba en la ventana al empezar a tocar** (`pointerdown`), no al soltar: salir del campo con ese toque ya pintó lo nuevo. Se comprueba en Chromium con `touchscreen.tap` sobre la misma coordenada; en jsdom todo mide cero.
- **Un botón contesta sólo por lo que su aviso enseñaba** (T-4.82): en un iPhone tocarlo puede no sacar el cursor del campo, y el texto ya es otro. Antes de contestar se revisa lo de ese momento; si cambió, el toque lo enseña y no contesta (`siDiceLoMismo`, `loEscrito.ts`).
- **Un campo donde puede ir un alérgeno no lleva `maxLength`** (T-4.82): corta lo pegado sin decirlo. Entra entero, dice «Máximo 300 letras: sobran 105.» y no se guarda; se cuenta como el servidor (`largoEnPuntos`, sin las orillas).
- **Un botón que no hizo lo suyo se nota donde se tocó** (T-4.82): si un campo detuvo «Guardar», el foco va al primero con `aria-invalid` y la pantalla baja o sube hasta él (`EditorPlatillo.enviar`); un aviso junto a un campo que no se ve es un botón muerto.
- **Lo que se acumula al pintar se guarda como llegó y se calcula aparte** (T-4.82, `usePlatillo.versiones`): guardar el resultado sólo es seguro si calcularlo dos veces da lo mismo, y con texto de un restaurante no lo daba («chiles secos…, chocolate»). React lo pintaba sin fin y se caía toda el área del comensal.
