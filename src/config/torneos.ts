/** Límites de equipos y torneos. Se ajustan aquí, sin tocar la lógica. */
export const EQUIPOS = {
  /** Equipos activos o pendientes que puede tener a la vez un jugador */
  MAX_POR_JUGADOR: 20,
  /** Equipos a la vez con un compañero sin cuenta: sin tope, cualquiera llenaría un torneo de parejas inventadas */
  MAX_SIN_CUENTA: 1,
  /** Paleta fija: todos se leen bien sobre fondo claro y oscuro en el cuadro */
  COLORES: [
    "#E5484D",
    "#F76B15",
    "#FFC53D",
    "#30A46C",
    "#12A594",
    "#3E63DD",
    "#8E4EC6",
    "#E93D82",
  ],
} as const;

export const TORNEOS = {
  /** Límites del torneo "de bar", el que puede crear cualquier cuenta */
  BAR: { MAX_PAREJAS: 32, MAX_COLABORADORES: 1 },
  /** Minutos que tiene la pareja rival para confirmar o rechazar un resultado */
  PLAZO_CONFIRMACION_MIN: 5,
  /**
   * Un torneo sin terminar deja de enseñarse (lista pública y avisos de inicio) cuando su fecha
   * pasó hace más de DIAS_TRAS_FECHA y además lleva DIAS_SIN_ACTIVIDAD sin ningún cambio.
   * La actividad mantiene a la vista las liguillas que duran semanas.
   */
  CADUCIDAD: { DIAS_TRAS_FECHA: 2, DIAS_SIN_ACTIVIDAD: 14 },
  /** Tiempo máximo que una operación reserva el torneo para sí */
  BLOQUEO_MS: 10_000,
} as const;
