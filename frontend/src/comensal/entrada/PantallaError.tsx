import { useEffect, useState, type ReactNode } from 'react';

import { Boton } from '../../compartido/componentes';
import { Pantalla, estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import type { ClaseError, DetallesRechazo } from './errores';
import estilos from './Entrada.module.css';
import { useFocoEnTitulo } from './useFocoEnTitulo';

interface Copia {
  simbolo: string;
  titulo: string;
  texto: string;
  boton?: string;
}

function copiaDe(clase: ClaseError, restaurante: string | null, detalles: DetallesRechazo | null): Copia {
  switch (clase) {
    case 'fuera_de_la_mesa':
      // Retirado o flotante (AC-28.x): el servidor ya no lo tiene en la mesa; reintentar sólo lo vuelve a sentar.
      return {
        simbolo: '→',
        titulo: 'Ya no estás en la mesa',
        texto: `${restaurante ? `El personal de ${restaurante} te quitó de esta mesa o tu lugar ya se liberó. ` : 'Tu lugar en esta mesa ya no está. '}Si sigues aquí, habla con tu mesero o abre la mesa de nuevo.`,
        boton: 'Abrir la mesa de nuevo',
      };
    case 'salio':
      return {
        simbolo: '✓',
        titulo: 'Saliste de la mesa',
        texto: `Tu lugar quedó libre${restaurante ? ` en ${restaurante}` : ''}. Gracias por la visita; si cambias de opinión, puedes volver a entrar.`,
        boton: 'Volver a entrar',
      };
    case 'ya_en_otra_mesa': {
      // AC-34.1: no lo movimos y se le dice dónde está. No se presenta como control de seguridad (AC-34.5).
      const donde = detalles?.mesaNumero != null ? `la mesa ${detalles.mesaNumero}` : 'otra mesa';
      const de = detalles?.restauranteNombre ?? restaurante;
      return {
        simbolo: '↩',
        titulo: `Ya estás en ${donde}${de ? ` de ${de}` : ''}`,
        texto: 'No te movimos de ahí y tu orden sigue donde la dejaste. Vuelve a tu mesa; cuando termines, o si sales de ella, podrás sentarte en otra.',
      };
    }
    case 'mesa_cerrando':
      return {
        simbolo: '·',
        titulo: 'Esta mesa está cerrando su cuenta',
        texto: `${restaurante ? `Habla con tu mesero de ${restaurante}` : 'Habla con tu mesero'}: te ayuda a sumarte o a elegir otra mesa.`,
      };
    case 'espera_vencida':
      // AC-29.15: pasaron los 10 min sin «mesa limpia». Sin botón: volver a preguntar sería un escaneo nuevo (otro aviso, otra espera).
      return {
        simbolo: '·',
        titulo: 'Tu mesa todavía no está lista',
        texto: `${restaurante ? `Habla con tu mesero de ${restaurante}` : 'Habla con tu mesero'}: te ayuda a sentarte en cuanto la mesa esté lista. Si ya la preparó, vuelve a escanear el QR.`,
      };
    case 'mesa_ocupada':
      return {
        simbolo: '·',
        titulo: 'Esta mesa está ocupada',
        texto: 'Ahora mismo hay varias personas pidiendo entrar. Habla con tu mesero y te ayuda a sentarte.',
        boton: 'Intentar de nuevo',
      };
    case 'restaurante_cerrado':
      return {
        simbolo: '☾',
        titulo: 'Ahora estamos cerrados',
        texto: `${restaurante ? `${restaurante} no está recibiendo pedidos por ahora. ` : ''}Puedes ver el menú mientras tanto.`,
      };
    case 'mesa_invalida':
      // Misma pantalla para un código desconocido, revocado o de otro restaurante (AC-01.3).
      return {
        simbolo: '?',
        titulo: 'No encontramos esta mesa',
        texto: 'Pide al personal que te comparta el QR de la mesa y vuelve a escanearlo.',
      };
    case 'no_disponible':
      // Sin botón: volver a pedirlo no cambia nada.
      return {
        simbolo: '–',
        titulo: 'Este menú ya no está disponible',
        texto: 'Pregunta al personal por la carta del restaurante.',
      };
    case 'cerrada':
      return {
        simbolo: '✓',
        titulo: 'La mesa se cerró',
        texto: `${restaurante ? `Gracias por visitar ${restaurante}. ` : 'Gracias por la visita. '}Si sigues en la mesa, ábrela de nuevo y empieza otra ronda.`,
        boton: 'Abrir la mesa de nuevo',
      };
    case 'llena':
      return {
        simbolo: '12',
        titulo: 'Esta mesa ya está completa',
        texto: 'Todos los lugares de la mesa están ocupados. Pide al mesero que te ayude a sumarte.',
        boton: 'Intentar de nuevo',
      };
    case 'sin_conexion':
      return {
        simbolo: '…',
        titulo: 'Sin conexión',
        texto: 'No pudimos conectar con Carta. Revisa tu señal; lo intentamos de nuevo en cuanto vuelva.',
        boton: 'Reintentar',
      };
    case 'limite':
      return {
        simbolo: '⏳',
        titulo: 'Vamos un poco rápido',
        texto: 'Hubo muchos intentos seguidos. Espera unos segundos y vuelve a probar.',
        boton: 'Reintentar',
      };
    case 'llave_necesaria':
      // AC-42.12: nada de lo que llega de fuera avisa a alguien; la persona sigue viendo el menú.
      return {
        simbolo: '·',
        titulo: 'Pide tu entrada a la mesa',
        texto: 'Para pedir desde tu teléfono, tu mesero te da la entrada a tu mesa. Mientras tanto puedes ver el menú.',
      };
    case 'codigo_incorrecto':
      return { simbolo: '·', titulo: 'Ese código no es', texto: 'Revisa las seis cifras en la pantalla de quien te da la entrada o apunta la cámara de tu teléfono a su QR.' };
    case 'llave_vencida':
      // AC-42.9: sin decir por qué (vencida, sin lugares o sustituida).
      return { simbolo: '·', titulo: 'Esta entrada ya no vale', texto: 'Pide que te den otra.' };
    case 'entrada_cerrada':
      return { simbolo: '·', titulo: 'La entrada a esta mesa está cerrada', texto: 'Tu mesero puede dar la entrada.' };
    case 'tope_de_piezas':
      return { simbolo: '·', titulo: 'Para un pedido así, habla con tu mesero', texto: 'Tu orden ya tiene muchas piezas; tu mesero te ayuda con el resto.' };
    case 'sobre_ti_mismo':
      return { simbolo: '·', titulo: 'Eso no se puede', texto: 'No puedes decir que no te conoces a ti mismo.' };
    case 'entro_antes_que_tu':
      return { simbolo: '·', titulo: 'Eso no se puede', texto: 'Sólo puedes decirlo de quien entró a la mesa después que tú.' };
    case 'sin_pase':
      return {
        simbolo: '·',
        titulo: 'Tu lugar en la mesa venció',
        texto: `${restaurante ? `Escanea el QR de tu mesa para ver el menú de ${restaurante}` : 'Escanea el QR de tu mesa para ver el menú'}; tu mesero te da la entrada a tu mesa.`,
      };
    case 'credencial':
      return {
        simbolo: '!',
        titulo: 'No pudimos guardar tu lugar',
        texto: 'Tu navegador no nos dejó recordarte en esta mesa. Revisa que no bloquee las cookies de este sitio e inténtalo de nuevo.',
        boton: 'Intentar de nuevo',
      };
    default:
      return {
        simbolo: '!',
        titulo: 'Algo salió mal',
        texto: 'Fue de nuestro lado, no tuyo. Inténtalo de nuevo en un momento.',
        boton: 'Reintentar',
      };
  }
}

export interface PropsPantallaError {
  clase: ClaseError;
  restaurante?: string | null;
  /** Lo que el servidor adjuntó al rechazo (mesa y restaurante); sólo para el texto. */
  detalles?: DetallesRechazo | null;
  /** Segundos que pidió esperar el servidor (429); el botón se activa al terminar. */
  reintentarEn?: number | null;
  onReintentar: () => void;
  /** Acciones extra bajo el botón (p. ej. «Volver al menú» en el detalle del platillo). */
  children?: ReactNode;
}

/** Pantalla de fallo de la entrada, en el lenguaje de la marca. */
export function PantallaError({ clase, restaurante = null, detalles = null, reintentarEn = null, onReintentar, children }: PropsPantallaError) {
  const copia = copiaDe(clase, restaurante, detalles);
  const titulo = useFocoEnTitulo();
  const [falta, setFalta] = useState(clase === 'limite' ? Math.min(Math.ceil(reintentarEn ?? 5), 60) : 0);
  const [reintentando, setReintentando] = useState(false);

  useEffect(() => {
    if (falta <= 0) return;
    const t = setTimeout(() => setFalta((f) => f - 1), 1000);
    return () => clearTimeout(t);
  }, [falta]);

  return (
    <Pantalla>
      <div className={e.centrado} role="alert">
        <div className={e.ilustracion} aria-hidden="true">
          {copia.simbolo}
        </div>
        <h1 ref={titulo} tabIndex={-1} className={`${e.titulo} ${estilos.titulo}`}>
          {copia.titulo}
        </h1>
        <p className={e.texto}>{copia.texto}</p>
        {copia.boton && (
          <Boton
            disabled={falta > 0}
            cargando={reintentando}
            onClick={() => {
              if (reintentando) return; // un segundo toque no lanza otra entrada
              setReintentando(true);
              onReintentar();
            }}
          >
            {falta > 0 ? `${copia.boton} (${falta} s)` : copia.boton}
          </Boton>
        )}
        {children}
      </div>
    </Pantalla>
  );
}
