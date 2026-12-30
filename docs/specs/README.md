# Especificaciones de features fuera del plan

Aquí viven las specs de lo que **no está** en `docs/plan/04_Fases_y_Tareas.md`: features nuevas, cambios de alcance o briefs que resultaron ambiguos y hubo que especificar de nuevo. Se escriben con `/especificar` **antes** de planear y de tocar código (`docs/plan/07_Spec_Driven.md` §2.2).

| Spec | Nombre | Estado | Entró al plan como |
|---|---|---|---|
| [001](001-ciclo-de-la-mesa/spec.md) | Ciclo de vida de la mesa y del comensal | aprobada (13-nov-2026), con enmiendas del 6, 7, 13, 18, 22 y 23-dic-2026 (la del 18, por la Spec 004) | Fase 3 de 04 §7 (T-3.0 a T-3.26) |
| 002 | Planes (reservada) | sin escribir | Calvin la nombró así para sus posturas sobre planes (04 §11, fila del 13-nov-2026) |
| [003](003-aparatos-del-personal/spec.md) | Aparatos autorizados del personal | aprobada (13-dic-2026), con enmiendas del 16, 17 y 23-dic-2026 | ADR-019 y T-3.27 a T-3.29 en la fase 3 de 04 §7, antes del primer restaurante real |
| [004](004-la-llave-de-la-mesa/spec.md) | La llave de la mesa (enmienda la 001) | aprobada (18-dic-2026, Calvin, con sus 13 lecturas) | ADR-021; T-4.22 a T-4.26 en 04 §8, antes del piloto |
| [005](005-panel-en-su-subdominio/spec.md) | El panel en su propia dirección | aprobada (23-dic-2026, Calvin, con sus 8 lecturas) | ADR-023; T-4.39 a T-4.43 en 04 §8, antes de v0.3.0 |
| [006](006-baja-de-un-restaurante/spec.md) | Dar de baja un restaurante | aprobada la etapa 1 (23-dic-2026, Calvin, con sus 8 lecturas); la etapa 2 espera al abogado | ADR-024; T-4.47 y T-4.48 en 04 §8, antes del piloto |
| [007](007-avisos-al-dueno/spec.md) | Avisos al dueño fuera del panel | aprobada (23-dic-2026, Calvin, con sus diez decisiones) | ADR-025; T-4.58 a T-4.61 en 04 §8, antes del piloto |
| [008](008-usuarios-simulados/spec.md) | Usuarios simulados: una noche entera y visitantes sin guion | aprobada (24-dic-2026, Calvin, con sus 4 lecturas) | T-4.67 y T-4.68 en 04 §8, antes del piloto |
| [009](009-ingredientes-del-platillo/spec.md) | Los ingredientes del platillo | aprobada (25-dic-2026, Calvin: E1, con B33 a B36) | T-4.81 a T-4.85 en 04 §8, antes del piloto |
| [010](010-los-datos-de-quien-come/spec.md) | Los datos de quien come | aprobada (26-dic-2026, Calvin: B48) | T-4.108 a T-4.110 en 04 §8, después de la v0.3.0 y antes del primer restaurante real |
| [011](011-los-textos-legales-en-su-sitio/spec.md) | Los textos legales en su sitio | aprobada (Calvin, 27-dic-2026: B51 a B54) | ADR-027; T-4.112 a T-4.119 en 04 §8, después de la v0.3.0 y antes del primer restaurante real |
| [012](012-pedir-como-en-el-prototipo/spec.md) | Pedir como en el prototipo | borrador (30-dic-2026), con maqueta; espera que Calvin conteste sus cinco preguntas y cuándo entra | T-4.147 a T-4.155, reservadas y sin escribir en 04 |

Convenciones:
- Carpeta `NNN-nombre-en-espanol/` con `spec.md` (numeración consecutiva desde `001`).
- Los criterios usan IDs `AC-NN.y` con un número de historia nuevo (`US-NN`, continúa después de la última; hoy la siguiente libre es US-51; US-50 la usa la Spec 012) para que `scripts/verificar_trazabilidad.py` los rastree cuando entren al plan.
- Una spec aprobada no se edita para cambiar su sentido: se escribe otra que la sustituye y se enlaza.
- Excepción: una decisión de Calvin que ajusta un criterio se escribe en la misma spec, en el criterio, con «*Enmienda del <fecha> (decisión de Calvin)*», y con su fila en 04 §11.
