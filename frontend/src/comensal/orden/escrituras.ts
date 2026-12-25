/**
 * Las escrituras de la orden en curso y las terminadas. Una lectura de la mesa que salió antes de que terminara la última
 * puede no traerla: su «mi orden» no se pinta y se pide otra (T-4.69). Cada petición lleva plazo, así que la espera acaba.
 */
export function crearEscrituras() {
  let enCurso = 0;
  let terminadas = 0;
  let esperan: (() => void)[] = [];
  return {
    terminadas: () => terminadas,
    enCurso: () => enCurso > 0,
    /** Anota una escritura; devuelve con qué se da por terminada, salga bien o mal. */
    empezar(): () => void {
      enCurso += 1;
      return () => {
        enCurso -= 1;
        terminadas += 1;
        if (enCurso > 0) return;
        const avisar = esperan;
        esperan = [];
        for (const f of avisar) f();
      };
    },
    /** Se cumple cuando no quede ninguna en curso. */
    quietas: (): Promise<void> => (enCurso === 0 ? Promise.resolve() : new Promise<void>((r) => esperan.push(r))),
  };
}

export type Escrituras = ReturnType<typeof crearEscrituras>;
