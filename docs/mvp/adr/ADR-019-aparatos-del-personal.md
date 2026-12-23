# ADR-019 — La entrada del personal sólo se abre en aparatos que el dueño autorizó; el PIN dice quién es quién

**Estado:** aceptada (Calvin, 2026-12-13), con enmienda del 2026-12-23 (B26) · **Fecha:** 2026-12-13 · **Enmienda:** [ADR-013](ADR-013-personal-con-pin.md), punto 5 («sin dispositivos autorizados»), y 01 §4 (P16 pasa de la v2 a la v1, simplificada) · **Spec:** [003](../../specs/003-aparatos-del-personal/spec.md) · **Tareas:** T-3.27 (servidor), T-3.28 (panel), T-3.29 (app del personal)

## Contexto

`/staff/<slug>` enseña a cualquiera los nombres del personal activo y el teclado de PIN (AC-26.1), y el `slug` es el del menú público.

T-3.4 puso un bloqueo progresivo por persona para frenar a quien adivina PINs: desde el 5.º fallo seguido, con tope de 30 min [supuesto de T-3.4, 04 §11]. Ese mismo bloqueo deja a cualquiera, desde su casa, dejar sin entrar a una mesera a mitad del servicio. Además, una cookie del personal robada sirve 12 h desde cualquier aparato (AC-26.3).

Calvin pidió el 7 de diciembre que la página del personal sólo se vea desde un aparato autenticado o prevalidado. El 13 de diciembre aprobó la Spec 003 y decidió que entra antes del primer restaurante real.

El ADR-013 descartó en noviembre el «token de dispositivo» del TDD de agosto porque exigía una tableta en la barra. Aquí no se exige ninguna: cualquier teléfono o tablet del personal se autoriza una vez, y el PIN sigue diciendo quién actúa.

## Decisión

1. **Dos credenciales en `/op`.**
   - La del **aparato** dice que ese navegador está autorizado para un restaurante. Es una cookie `HttpOnly; Secure; SameSite=Strict` del propio sitio, de vida larga y revocable en la base.
   - La de la **persona** es la cookie `carta_personal` de 12 h. *Enmienda del 16 de diciembre de 2026 (decisión de Calvin; T-4.15, AC-41.13):* sólo vale con la misma autorización del aparato con la que se emitió. Antes de la enmienda, un aparato dado de baja y vuelto a autorizar antes de 12 h devolvía la sesión de la última persona al recargar, sin PIN.
   - Toda ruta de `/op` exige la del aparato, antes que la de la persona, con la misma respuesta para un aparato sin autorizar, vencido, dado de baja o de otro restaurante. Lo mismo vale para la lista de nombres, para `entrar` y para la línea de avisos.
2. **El aparato da el primer paso** (Spec 003, decisión 2).
   - Sin autorización, el aparato recibe un código corto de un solo uso y su QR, que vence a los 10 min [supuesto].
   - El dueño, con su sesión del panel (Firebase), lo aprueba y le pone nombre.
   - El aparato se entera preguntando cada 5 s sólo mientras la pantalla se ve (ADR-018, punto 10). El código se guarda como hash, nunca en claro.
3. **Sólo el `propietario` autoriza, renombra y da de baja** (Spec 001, «Quién es «el dueño»»). Para cualquier otra persona, esas rutas responden el 404 de siempre.
4. **Vencimiento y baja.**
   - La autorización vence tras 3 días sin usarse (decisión de Calvin). Cada petición del personal desde el aparato renueva el último uso, sin escribir en la base en cada petición más de lo necesario.
   - La baja es definitiva (`activo = false`, regla dura 9). Corta la línea en el siguiente aviso o latido y saca a la persona en su siguiente petición.
5. **Un aparato, un restaurante:** autorizarlo en otro le retira la autorización del primero.
6. **Al activarse, ninguna sesión del personal emitida antes sirve sin un aparato autorizado.** Esto se cumple con el punto 1, sin una migración de datos aparte.
7. **Topes por restaurante:** 10 códigos pendientes y 20 aparatos autorizados [supuestos, se revisan con el piloto]. Los intentos cuentan con los límites de `/op`.
8. **Sin huella del aparato:** el aparato es su cookie. No se guarda modelo, sistema ni IP fija.

### Enmienda del 23 de diciembre de 2026: el dueño autoriza su propio teléfono sin código (B7 y B26, T-4.64)

Calvin no quiere escribir un código en el mismo teléfono donde ya tiene abierto su panel. El panel y la app del personal van a vivir en direcciones distintas (ADR-023), y ninguna puede leer la sesión de la otra. Entonces:

1. **El permiso nace en el panel,** con la sesión del `propietario` y dentro de los límites de `/admin`: 256 bits al azar, dos minutos [supuesto], un solo uso; la base guarda sólo su SHA-256.
2. **Viaja después de `#`** a la entrada del personal, en la misma pestaña. No llega al servidor ni a sus registros, y se borra de la barra antes de pintar, como el secreto de la llave de la mesa (T-4.24).
3. **El teléfono pregunta antes de canjearlo,** con el nombre del restaurante, y dice si deja de servir en otro (AC-41.12).
4. **El canje crea un aparato como cualquier otro:** su cookie, su baja, sus 3 días, su tope de 20 y su PIN. No da sesión de nadie.
5. **El código se queda para todos los demás aparatos,** y para el ícono de la pantalla de inicio de un iPhone, que guarda sus cookies aparte de Safari [por comprobar con el iPhone de Calvin].

La primera alternativa de abajo descartó un enlace para aparatos **ajenos** por dos razones que aquí no aplican: el dueño tiene el aparato en la mano, y el ícono se queda con el código.

## Alternativas consideradas

| Alternativa | Por qué no |
|---|---|
| El dueño genera un enlace o QR que el aparato abre | En el iPhone, una app añadida a la pantalla de inicio guarda sus cookies aparte de Safari [por comprobar en T-3.29 con el iPhone de Calvin]: el enlace autorizaría Safari y no la app. Además, el dueño no ve qué aparato está aprobando |
| Comprobar el aparato sólo en la pantalla de entrada | Una cookie del personal robada seguiría sirviendo 12 h desde cualquier lugar, y la baja de un aparato no sacaría a nadie |
| Cuentas por mesero (Firebase) | Ya la descartó el ADR-013 por la fricción con personal que rota |
| Huella del navegador o lista de IP del local | Frágil (las IP cambian, el 4G del mesero no es la del local) y más dato del que hace falta |
| Bajar sólo el tope del bloqueo del PIN | No quita los nombres a la vista ni la cookie robada; sólo reduce el daño |

## Consecuencias

- **Positivas:**
  - Desde fuera del restaurante no se ven nombres, no se prueban PINs y no se bloquea a nadie.
  - Una cookie robada no sirve fuera de un aparato autorizado.
  - El dueño sabe qué aparatos operan su piso y cuándo se usaron.
- **Negativas:**
  - Un aparato que borra sus datos de navegación pierde la autorización.
  - Con 3 días sin uso, un aparato que sólo se usa en fin de semana vence cada semana.
  - Abrir el piso exige al dueño presente la primera vez en cada aparato.
  - Quien se queda con un aparato autorizado entra con cualquier PIN que conozca. Lo mitiga la baja.
- **Costo por petición:** una consulta por índice más en cada ruta de `/op`, para comprobar el aparato. Se mide en T-4.4 junto con la de `personal_actual`.
- **Reversible:** sí. Quitar la comprobación devuelve el comportamiento del ADR-013; las tablas quedan como registro.

## Verificación

- **Prueba parametrizada** sobre **todas** las rutas de `/op` (las de T-3.13 más las que vengan): sin aparato autorizado, ninguna entrega datos del restaurante ni acepta un PIN.
- **Pruebas de los casos del aparato:**
  - un aparato dado de baja corta su línea en el siguiente aviso o latido;
  - uno de otro restaurante recibe la misma respuesta que uno sin autorizar;
  - uno con 3 días sin usarse ya no entra (reloj simulado);
  - aprobar el mismo código dos veces a la vez deja un solo aparato;
  - el código no se guarda en claro;
  - sólo el `propietario` autoriza.
- **Pasada en Chromium** contra uvicorn con dos workers: autorizar desde el panel y ver la lista de nombres en el otro aparato.
- **Ensayo (T-4.7):**
  - autorizar la tablet y un teléfono, con el tiempo cronometrado;
  - comprobar en un iPhone con la app en la pantalla de inicio el supuesto de la tabla de alternativas.
