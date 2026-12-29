# ADR-026 — La nota de un pedido confirmado se puede vaciar, nunca escribir

**Estado:** aceptada (Calvin, 2026-12-26, tarjeta B48: «Sí a los cuatro, desde ahora»; el punto 5, Calvin, 2026-12-27, tarjeta B55; el cómo lo escribió T-4.108 y lo revisa la maestra) · **Fecha:** 2026-12-26 · **Ajusta por segunda vez:** INV-3 (la primera, [ADR-017](ADR-017-el-personal-lleva-el-ciclo.md), punto 8) · **No cambia:** INV-4 ni su puerta ([03 §5.1](../../plan/03_Datos_v1.md)) · **Especificación:** [Spec 010](../../specs/010-los-datos-de-quien-come/spec.md) (US-48, AC-48.1 a AC-48.7, AC-48.13 y AC-48.14)

## Contexto

- **La nota para la cocina es el único texto libre del comensal que llega al servidor**, hasta 140 caracteres (`item_orden.notas`). Puede decir «soy alérgica a…»: un dato de salud ([inventario](../../legal/inventario-de-datos.md), §3.2).
- **INV-3 la congela con el pedido.** `fn_item_orden_inmutable` rechaza cualquier cambio de un ítem confirmado, también a quien opera Carta. Si una persona pide que quiten sus datos, hoy no se puede cumplir, y la ley da 20 días hábiles para contestar y 15 para hacerlo ([marco legal](../../research/2026-12-26-marco-legal-de-carta.md), §2).
- **INV-3 protege la cuenta:** que nadie cambie qué se pidió, a qué precio y cuánto. Una nota vacía no cambia ninguna de las tres. Una nota **distinta** sí: haría decir a la persona algo que no pidió.

## Decisión

1. **Un ítem confirmado admite un cambio más: `notas` de algo a `NULL`**, con todas las demás columnas idénticas y con una puerta abierta. Cualquier otra cosa se rechaza igual con ella abierta: otra nota, el precio, la cantidad, el estado, un ítem nuevo o un borrado.
2. **La puerta es propia:** `SET LOCAL carta.vaciar_notas = 'si'`, hasta el final de la transacción, y `fn_puerta_de_las_notas()` la lee. Tiene la forma de la de `0015`, con la misma lección: si alguien la abre con `SET` a secas, la función cierra ese valor al usarla, para que no se quede en la conexión del pool.
3. **La abre sólo `app/services/derechos.py`**, para dos cosas: quitar los datos de **una** persona que lo pide, y vaciar las notas **30 días** [supuesto] después de confirmar el pedido (la de uno que nadie confirmó, que no necesita la puerta, 30 días después de que la persona se fue, dejó su cuenta en la mesa o la mesa terminó). Una prueba que lee el código falla si la nombra otro archivo, o si otro usa las funciones que la abren.
4. **Vaciar notas de una mesa que ya terminó no despierta ninguna pantalla.** `fn_avisar_cambio` deja de avisar por un ítem cuya sesión está `cerrada`: ninguna pantalla los enseña, y al cerrarse la sesión ya avisó. Con cualquier otro estado avisa como siempre, porque ahí la nota puede estar en la memoria de otro worker. **La regla nombra el estado que calla, no los que avisan:** uno nuevo cae del lado de avisar, porque un aviso que falta es una comanda que no suena.
5. **Nada de quien comió se quita a petición mientras su mesa siga abierta**, ni insistiendo: ni la nota, ni el apodo, ni su conteo de uso (Calvin, B55: «las notas son para la comida»). La nota puede ser una alergia que la cocina todavía lee, y la cuenta todavía puede moverse. Lo que cuenta es la mesa, no si la persona sigue en ella, y se decide con la mesa ya tomada. Cuando el restaurante la libera se quita, aunque la cuenta haya quedado sin cobrar: esperar más no serviría de nada. Volver a quitar en una copia restaurada no espera, porque esa solicitud ya se cumplió una vez.
6. **Lo quitado se vuelve a quitar con una constancia** que se guarda fuera de la base: de qué clase de persona se trata, el número interno de su fila y el día. No lleva apodo, nombre, nota, mesa ni restaurante. Si se incluyó a mano un aparato, detrás va su código, que tampoco dice de quién es.

## Alternativas descartadas

- **Usar la puerta del borrado (INV-4).** Abre los `DELETE` de toda la historia: quien quisiera vaciar una nota podría borrar un pedido. Y hoy ningún módulo de `app/` la abre; dejaría de ser verdad.
- **Admitir el cambio sin puerta.** Más simple, pero un descuido vaciaría la nota de un pedido que la cocina está haciendo.
- **Apagar el disparador** (`DISABLE TRIGGER`, `session_replication_role`). Quita las tres protecciones a la vez, para todos, y toma la tabla entera; `carta_app` no puede, y no debe poder.
- **Borrar el ítem o la persona.** La cuenta del restaurante perdería lo que se pidió y se pagó.
- **Guardar la nota en otra tabla, que sí se borre.** Es lo más limpio si se empezara hoy. Cambia lo que leen la cocina, la cuenta y los respaldos, en la tabla más caliente, para el mismo resultado.
- **Cifrar cada nota y tirar la llave.** Alcanzaría también a los respaldos. Pide guardar una llave por nota fuera de ellos: un sistema más que perder, por 30 días de diferencia que el aviso ya dice.
- **Una tabla con lo que se quitó, en la base.** Al restaurar una copia de antes, esa tabla vuelve también a como estaba. Por eso la constancia vive fuera.
- **Esperar a la purga de 24 meses.** No cumple con quien lo pide hoy, y guarda dos años un dato de salud que a la cocina le sirvió una noche.
- **Avisar con una segunda marca en la transacción** («no avises»). Callaría también los cambios que otro worker necesita ver.

## Consecuencias

- Positivas: se puede cumplir lo que promete el aviso, y el dato más delicado dura 30 días en lugar de 24 meses.
- **Lo vaciado no vuelve**, salvo en los respaldos, donde sigue hasta 30 días. Restaurar uno obliga a volver a quitar (`deploy/README.md`).
- INV-3 tiene ya dos excepciones, cada una con su forma exacta. Una tercera es otro ADR.
- **Es contra los descuidos, no contra quien tiene la contraseña de la base**, que puede abrir la puerta. Con ella sólo vacía notas.
- Un índice parcial más en `item_orden`, sólo con los ítems que tienen nota: lo que mide y lo que cuesta, en 03 §7.

## Verificación

`tests/integration/test_derechos_puerta.py` (qué deja pasar y qué rechaza, cerrada y abierta, con `SET` a secas y con el pool), `test_derechos_notas.py` (la tanda, sus plazos y quién se entera) y `test_derechos_comensal.py` (quitar, restaurar y volver a quitar); la prueba de quién nombra la puerta, en `tests/unit/test_derechos_vigilancia.py`. Se revisa si legal fija otro plazo que 30 días, o si aparece otro texto libre del comensal.
