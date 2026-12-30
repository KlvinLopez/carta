# ¿Puede regresar un menú viejo? — medición del 2026-12-29

*Lo escribe `frontend/scripts/medir-menu-viejo.mjs` (T-4.125): ninguna cifra está a mano. Cómo se repite: su primer comentario.*

**Contesta:** si un teléfono que ya vio un platillo agotado puede volver a verlo disponible, porque el otro worker le contesta con su copia de antes.

**Resultado:** en un navegador con su perfil en disco, que es lo normal, regresó **0 de 40** veces, y en 39 de ellas el otro worker seguía contestando con lo de antes cuando el teléfono volvió a mirar. En el control, que no guarda nada, regresó **15 de 15**. En una sesión que sólo vive en memoria depende del motor: Chromium, 0 de 12; WebKit de Playwright, 3 de 3.

| Motor | Teléfono | Vieron «Agotado» | Volvieron a mirar con lo viejo vivo | Regresaron | Peticiones por minuto y teléfono |
|---|---|---|---|---|---|
| Chromium | Perfil en disco, sin service worker | 16 | 16 | 0 | 2.1 |
| Chromium | Perfil en disco, segunda visita, con el service worker al mando | 16 | 16 | 0 | 2.1 |
| Chromium | Sesión sólo en memoria, sin service worker | 12 | 12 | 0 | 2.1 |
| Chromium | Control: el navegador no guarda nada | 12 | 12 | 12 | 8.5 |
| WebKit de Playwright | Perfil en disco, sin service worker | 4 | 3 | 0 | 2.6 |
| WebKit de Playwright | Perfil en disco, segunda visita, con el service worker al mando | 4 | 4 | 0 | 2.9 |
| WebKit de Playwright | Sesión sólo en memoria, sin service worker | 3 | 3 | 3 | 8.5 |
| WebKit de Playwright | Control: el navegador no guarda nada | 3 | 3 | 3 | 8.5 |

- **Por qué no regresa con el perfil en disco:** la copia del navegador vive lo que le quedaba a la del servidor (`max-age` descuenta su edad). Lo que se leyó después caduca después: cuando el teléfono vuelve a pedir, lo de antes ya no existe en ningún worker.
- **Cómo se provoca:** API local con dos workers y la semilla. Uno arma su copia 14 s después que el otro, y el dueño agota un platillo en el primero: el segundo siguió con lo de antes entre 22.5 y 24.5 s. A cada teléfono le contesta el que ya lo sabe hasta que lee «Agotado», y desde ahí siempre el atrasado: es el peor caso. Vuelve a la pestaña cada 5.3 s; uno de verdad pide el menú cada 25 s: aquí se pide mucho más seguido, para dar ocasión.
- **La sesión en memoria** es la de `newContext` de Playwright. Donde regresó, las peticiones por minuto son las del control: ese navegador no reusó el menú. Apple dice que un almacén así es el de la navegación privada ([documentación](https://developer.apple.com/documentation/webkit/wkwebsitedatastore/nonpersistent%28%29.md), consultada el 29 de diciembre de 2026); que una pestaña privada de Safari haga lo mismo es deducción, no está visto.
- **La primera versión de esta medición no valía:** daba 0 regresos sin que ningún teléfono hubiera tenido ocasión. Por eso las ocasiones se cuentan y, si a un grupo le faltan, el guion falla.
- **Lo que no dice:** no es un iPhone ni Safari, y delante no está Cloudflare.
- **Versiones:** Chromium 159.0.8154.112, 4 vueltas · WebKit de Playwright 26.6, 1 vuelta.
