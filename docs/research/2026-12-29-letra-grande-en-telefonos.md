# La letra grande del teléfono: qué le llega a Carta (T-4.130)

Medido el 29 de diciembre de 2026 en los teléfonos simulados de GitHub contra una copia local de Carta, con
`pruebas/telefonos/letra.mjs` (trabajos `ios-letra`, `ios-letra-18` y `android-letra`). Son simuladores, no aparatos.

La sonda abre «Mi orden», «Cerrar mi cuenta», las mesas del personal y el menú del panel, y apunta el tamaño de cada texto
a la vista y el de la raíz, con el ajuste de fábrica y con cada ajuste de letra grande. Compara además el alto de cada
renglón contra el ancho de la página, para ver también un ajuste que amplíe la página entera. Tres páginas de control que
no son de Carta dicen si el ajuste se aplicó de verdad.

| Teléfono | Sistema y navegador |
|---|---|
| iPhone 17 | iOS 26, Safari |
| iPhone 16 | iOS 18, Safari |
| Pixel 7 (emulador) | Android 16, Chrome 133.0.6943.137 |

## Lo que hace cada ajuste

| Ajuste | Raíz | Textos de Carta que crecen | Control |
|---|---|---|---|
| iPhone, letra del sistema `extra-extra-extra-large` | 16 px | **ninguno** (0 de 27, 28, 37 y 164) | sólo crece el texto con `font: -apple-system-body`, ×1.27 |
| iPhone, letra del sistema `accessibility-extra-large` | 16 px | **ninguno** | sólo ése, ×2.23 |
| iPhone, «aA» de Safari (tres toques en «A» grande, 150 %) | 16 px | **todos**, ×1.5 (alguno de las mesas y del panel no se pudo emparejar) | crecen los tres, ×1.5 |
| Android, letra del sistema (`font_scale` 1.3) | 16 px | **ninguno** (0 de 27, 28, 36 y 164) | crece ×1.31 **sólo** la página sin `text-size-adjust` |
| Android, letra del sistema (`font_scale` 2.0) | 16 px | **ninguno** | crece ×2.02 sólo esa página (el campo no) |
| Android, zoom de Chrome (Accesibilidad → zoom predeterminado, 231 %) | 16 px | **todos**, ×2.15 a ×2.35 (panel ×1.82 a ×2.35) | crecen los tres, ×1.75 a ×1.77 |

- **Ningún ajuste de letra de estos teléfonos pasó por la raíz.** El zoom de Chrome y el «aA» de Safari amplían la página
  entera: en Android la página de 412 px pasa a medir 178 px de ancho; en el iPhone, la de 402 px pasa a 268 (la de 393, a
  262). En ninguna se desbordó a lo ancho.
- **`text-size-adjust: 100%` (`base.css`) es lo que impide que la letra del sistema de Android llegue**: la única página de
  control que creció es la que no lo lleva. En iPhone no cambia nada.
- `<meta name="text-scale" content="scale">` no hizo nada en Chrome 133 ni en Safari, y `env(preferred-text-scale)` no
  existe en ninguno de los dos (la barra de control midió su valor de repuesto).

Android, «Cerrar mi cuenta»: de fábrica, con `font_scale` 2.0 y con el zoom de Chrome al 231 %.

![Android](2026-12-29-letra-grande-android.png)

iPhone (iOS 26), «Mi orden»: de fábrica y con la letra del sistema en `accessibility-extra-large`.

![iPhone](2026-12-29-letra-grande-iphone.png)

## Lo que se arregló

La raíz sí la cambian el ajuste de letra de un navegador de escritorio y de algunos de Android (regla 17 de
`/diseno-visual`), y ahí `body { font-size: 16px }` dejaba chico todo lo que heredaba su tamaño. Ahora va en `1rem`.
`verificar-letra.mjs` se pone en rojo si un texto a la vista no crece con la raíz, y mide además las pantallas del personal
(`letra-personal.mjs`), que no medía. Contra el código de antes daba 24 comprobaciones en rojo: textos que se quedaban en
16 px (Ajustes, «Conectar un iPhone», el alta, «Agotado», el detalle de la mesa) y, con la letra al 200 %, la cabecera del
personal, sus avisos y botones saliéndose de la pantalla.

Con la letra normal nada cambia de sitio: se compararon las capturas al 100 % de antes y de después a 320, 375, 390, 430,
768 y 1100 px, y las diferencias son datos (horas, códigos, direcciones, el orden de dos platillos, fotos sin cargar).

## Propuesta: que Carta pida la letra del sistema (la decide Calvin)

No está construido. Hoy quien agranda la letra de su teléfono no ve a Carta más grande, salvo que use el zoom del
navegador.

| Opción | Qué se cambia | Qué cambiaría en cada pantalla | Riesgo |
|---|---|---|---|
| Android: quitar `text-size-adjust: 100%` | una regla de `base.css` | los textos crecen hasta ×2 con el ajuste del teléfono; las cajas en px, no. **En las tres aplicaciones** | la raíz sigue en 16 px, así que los cortes `@container` en `rem` no se enteran y lo que hoy envuelve con letra grande no envolvería: habría que medir pantalla por pantalla |
| iPhone: `font: -apple-system-body` en la raíz | `base.css`, devolviendo la familia de Carta después | la raíz sigue el tamaño de texto de iOS y todo lo que va en `rem` crece | de fábrica la raíz pasa de 16 a 17 px (el «Large» de iOS): hay que compensarlo o todo crece un 6 % |
| `<meta name="text-scale" content="scale">` | una línea en cada página | nada todavía: ningún navegador medido lo aplica | ninguno hoy; cambiaría solo cuando el navegador lo soporte, y habría que volver a medir |

Recomendación (juicio, no medida): no tocar nada antes del piloto y volver a correr `android-letra` e `ios-letra` cuando
haya un Chrome o un Safari que aplique `text-scale`: es el camino que mueve la raíz, que es lo que Carta ya sabe seguir.

## Datos por conseguir

- Qué hace un teléfono de verdad de otra marca (Samsung Internet, el navegador de un fabricante): se obtiene pidiendo en el
  piloto una captura de «Mi orden» a quien use letra grande.
- El mismo cuadro con un Chrome más nuevo que el 133 del emulador: se obtiene al correr `android-letra` cuando cambie la
  imagen del emulador.

## Fuentes (consultadas el 29 de diciembre de 2026)

- Chrome en Android aplica la letra del sistema como zoom de página con «Accessibility Page Zoom» (aviso a `blink-dev`,
  2 de agosto de 2023): <https://groups.google.com/a/chromium.org/g/blink-dev/c/rTNCw0lHmZk>. En el emulador medido, con
  Chrome 133, `font_scale` no cambió el zoom.
- El control de zoom de Chrome en Android: <https://support.google.com/chrome/answer/96810?hl=en&co=GENIE.Platform%3DAndroid>.
- `<meta name="text-scale">` y `env(preferred-text-scale)`, borrador CSS Fonts 5:
  <https://drafts.csswg.org/css-fonts-5/>, resuelto en <https://github.com/w3c/csswg-drafts/issues/12380> (9 de julio de
  2025).
- En iOS la letra del sistema sólo llega con las fuentes `-apple-system-*` (WebKit, 27 de julio de 2015):
  <https://webkit.org/blog/3709/using-the-system-font-in-web-content/>.
- Safari no cambia con el tamaño de texto del sistema (comentarios hasta el 3 de diciembre de 2025):
  <https://github.com/w3c/csswg-drafts/issues/10674>.
