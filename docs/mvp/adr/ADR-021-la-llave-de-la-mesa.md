# ADR-021 — El QR de la mesa enseña el menú; a la mesa se entra con una llave que da alguien de la sala

**Estado:** aceptada (Calvin, 2026-12-18, al aprobar la Spec 004) · **Fecha:** 2026-12-18 · **Enmienda:** [ADR-017](ADR-017-el-personal-lleva-el-ciclo.md), punto 1 («la mesa se abre con el primer escaneo»), la alternativa descartada «QR que rota o código corto por sesión» y, por la tarjeta A14, el punto 6 (la solicitud de entrada) · **Especificación:** [`docs/specs/004-la-llave-de-la-mesa/spec.md`](../../specs/004-la-llave-de-la-mesa/spec.md) (US-42) · **Decisiones:** A11 a A15 del registro (`docs/plan/decisiones/registro.json`), contestadas por Calvin el 18 de diciembre de 2026 · **Insumo:** `docs/research/2026-12-18-entrada-segura-por-qr.md`

## Contexto

Con el ADR-017 la mesa se abre con el primer escaneo, y cada escaneo mete a la persona en la sesión viva de la mesa. Un QR impreso no puede guardar un secreto que rote, así que **la foto del QR es una llave**. Quien la guarda puede abrir una mesa vacía desde su casa o colarse en una ocupada. Lo que el ADR-017 puso para contenerlo actúa cuando alguien del local ya se dio cuenta: cerrar la entrada, las solicitudes, el tope por red (T-4.13) y regenerar el código.

La investigación del 18 de diciembre lo comprobó desde el código y probó tres diseños con dos revisores que no conocían su conclusión (informe §1, §4 y §5). Un control que se enciende desde fuera (un aviso, una solicitud, una puerta que se cierra) lo enciende quien ataca cuando quiere. Por eso la protección tiene que ser vivible siempre.

Calvin eligió el diseño del informe: «el mesero da la entrada» (A11), sin captcha, sin solicitudes a distancia y sin marca del atacante (A12), y con seis arreglos de fondo (A13).

## Decisión

1. **El QR impreso enseña el menú y nada más.** Escanear no abre la mesa, no crea un comensal, no escribe nada que dependa de quien escanea y no avisa a nadie. Quien escanea arma su orden en su teléfono (Spec 004, AC-42.1 a AC-42.3). *Sustituye el punto 1 del ADR-017* en lo que dice de abrir la mesa: ahora la abre quien entra primero.
2. **A la mesa se entra con una llave que enseña alguien de la sala.**
   - Es un QR y un código de seis cifras con vigencia y cupo.
   - El personal la da con «Dar entrada»: 3 min, para los lugares de la mesa.
   - Un comensal la da con «Agregar a alguien»: 2 min, para una persona.
   - El QR mete a la mesa de quien dio la llave. Las cifras sólo valen en la mesa cuyo QR se escaneó.
   - Cinco códigos equivocados apagan las cifras de una llave, nunca su QR.
   - La llave no se guarda en claro en ningún sitio.
   - Los plazos y los intentos son supuestos que fija el piloto (AC-42.4 a AC-42.11).
3. **Nada que llegue de fuera llega a una persona** (AC-42.12). Un escaneo, un código equivocado o un tope alcanzado no crean avisos ni solicitudes, ni bloquean a nadie. Por la tarjeta A14 (18 de diciembre de 2026), *sustituye el punto 6 del ADR-017*: la entrada cerrada, las 2 h en rojo, el tope por red y el horario dejan de producir solicitudes, y piden la llave. Fuera de horario vale la llave, y el ajuste «fuera de horario» sale del panel (tarjeta A15, AC-42.26).
4. **Dos variantes con el mismo mecanismo, como ajuste del restaurante.** La segura va por omisión y sólo la llave mete a alguien. En la cómoda se entra con sólo tocar «Unirme» mientras la mesa es nueva (20 min o la primera comanda atendida, si no está marcada, con la entrada abierta, en horario y bajo el tope por red); después, con la llave (AC-42.13, 42.14). El piloto alterna días entre las dos y decide cuál queda por omisión con D2 y D3 del informe.
5. **La mesa se ve a sí misma.**
   - Cuando alguien entra, los demás ven «Entró <alias>», con «No lo conozco».
   - Sacar a alguien lo confirman dos comensales o el personal, nunca uno solo.
   - El anfitrión, quien entra primero con la llave del personal, no tiene poderes de más (AC-42.15 a AC-42.17).
6. **El personal ve lo que necesita para decidir** (AC-42.18 a AC-42.22):
   - al ir a dar la entrada a una mesa pagada o en rojo, primero se le ofrece cerrarla;
   - cuántos teléfonos hay en la mesa;
   - «No había nadie» al liberar, que marca la mesa hasta que el dueño la regresa;
   - «Confirma en la mesa» en una comanda fuera de lo normal;
   - un tope de piezas por orden.
7. **Lo que mide el piloto no lleva nada del comensal** (AC-42.23 a AC-42.25):
   - las llaves y sus vías;
   - los minutos que miró el menú quien abre la mesa, según su teléfono;
   - las entradas por la red de los aparatos autorizados del restaurante, sólo como conteo y sin direcciones.

## Alternativas consideradas

| Alternativa | Por qué no |
|---|---|
| Dejar el ADR-017 como está (la foto es llave; se contiene después) | El primer golpe siempre entra; cada ataque pide reaccionar al personal y, como último recurso, reimprimir (informe §1.4) |
| A9 tal como Calvin lo decidió antes: modo protegido, Wi-Fi como pase, captcha y solicitudes al anfitrión con una puerta que se cierra a cada rechazo | Los dos revisores lo rompieron por cinco sitios (informe §4.3). El primer golpe es gratis cada día y el anfitrión puede ser el atacante. Los rechazos correctos cierran la puerta a la familia. Se aprueba por un nombre que escribe quien pide. Un guion paga el captcha de 1.20 a 2 dólares por cada mil [informe, F22]. Calvin lo sustituyó por A11 |
| Variante cómoda por omisión | El que se adelanta y el que entra en la ventana no se pueden impedir, y quien ataca decide cuándo una mesa pasa a pedir la llave (informe §4.2). Se queda como ajuste, y el piloto la mide |
| Wi-Fi del local como pase | Una dirección pública prueba, cuando mucho, que se está cerca; con la clave del letrero entra la banqueta (informe §5, fila 1). Sólo se cuenta (A12, D5) |
| Marcar al navegador o a la red del atacante | Con direcciones IPv4 compartidas el castigo cae sobre inocentes, y la marca se borra con una ventana privada (informe §9; A10 absorbida en A12) |
| App nativa, número verificado, NFC o QR que rota en la mesa | Reconocen o prueban presencia, pero piden registro o hardware: visión, fuera de la v1 (B14) |
| Código corto fijo por sentada, dictado en voz alta (primera versión del informe) | Un guion lo quema antes de que se dicte, y se oye mal con música (informe §5, filas 2 y 11). Lo sustituye la llave de 3 min que se enseña en pantalla, con un QR que no se apaga |

**Sobre la alternativa que el ADR-017 descartó («QR que rota o código corto por sesión»).** Su primera razón («lo impreso no puede rotar») no aplica: la llave vive en pantallas, no en papel. La segunda («el código corto añade fricción a cada mesa») sí aplica en la variante segura: cuesta un paso por comensal y esperar la primera pasada del mesero. Eso es justo lo que mide el piloto, y la variante cómoda existe por si la fricción pesa más de lo aceptable.

## Consecuencias

**Positivas:**
- Una foto del QR sólo enseña el menú, así que nunca hace falta reimprimir por una foto.
- Sin el gesto de alguien de la sala no hay primer golpe ni mesas fantasma.
- Nada de fuera llega al personal ni a la mesa.
- Quien sólo mira el menú deja de detener la ronda 1.

**Negativas:**
- En la variante segura, la primera ronda espera a que pase el mesero (supuesto del ataque operativo: 4 min de mediana y 10 en hora pico). Armar la orden mientras tanto quita casi toda esa espera.
- El mesero da unos 3 toques y 20 s por sentada [supuesto].
- Cinco tareas más antes del piloto (Spec 004 §9).
- Una parte de lo construido en la Fase 3 y en T-4.13, T-4.14 y T-4.18 se retira (T-4.26, tarjetas A14 y A15): las solicitudes de entrada, la espera de la mesa por limpiar y el ajuste «fuera de horario».

**Lo que no cierra** (Spec 004 §6):
- el que está dentro y ve la pantalla del mesero;
- el cómplice que reenvía la suya;
- el comensal que se fue sin cerrar su cuenta.

Los tres dejan rastro a la vista de la mesa.

**Datos personales:** ninguno nuevo (regla dura 10). La llave se guarda como hash y el conteo de la red no guarda direcciones.

## Verificación

- Los criterios AC-42.1 a AC-42.25 de la Spec 004 y los de la Spec 001 enmendados, indexados en [`01_Alcance_v1.md` §6](../../plan/01_Alcance_v1.md). Cada uno con su prueba marcada `@pytest.mark.ac(...)` o `// @ac` en T-4.22 a T-4.26, y `uv run python scripts/verificar_trazabilidad.py --tarea T-4.2x --estricto` en cada tarea.
- En staging, antes del piloto: una mesa de punta a punta con la variante segura y otra con la cómoda, en teléfonos reales.
- En el piloto: D1 a D7 del informe (§8). La alarma de D2, una caída de más de 15 puntos en las sentadas que piden por teléfono, decide si la variante cómoda pasa a ser la de omisión [supuesto del ataque operativo, a confirmar con Calvin].
