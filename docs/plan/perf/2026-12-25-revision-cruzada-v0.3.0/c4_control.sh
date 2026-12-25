#!/bin/sh
# El control del cruce 4: el mismo código con el candado del restaurante como estaba antes de T-4.49
# (`FOR UPDATE` al editar al equipo). La carga tiene que encontrar abrazos; si no, no prueba nada.
set -eu
mutado="$CRUCE_TRABAJO/mutado"
mkdir -p "$mutado"
git -C "$(git rev-parse --show-toplevel)" archive a4648ab | tar -x -C "$mutado"
[ -e "$mutado/.venv" ] || ln -s "$(git rev-parse --show-toplevel)/.venv" "$mutado/.venv"
python3 - "$mutado/app/services/personal.py" <<'P'
import sys
s = open(sys.argv[1]).read()
nuevo = s.replace(".with_for_update(key_share=True)  # deja pasar a las llaves foráneas (T-4.49)", ".with_for_update()")
assert nuevo != s
open(sys.argv[1], "w").write(nuevo)
P
export CRUCE_MUTADO="$mutado"
case "${1:-carga}" in
  carga) uv run --quiet python c4_carga.py 40 1 ;;
  parejas) uv run --quiet python c4_parejas.py 15 1 ;;
esac
