/** Límites de equipos y torneos. Se ajustan aquí, sin tocar la lógica. */
export const EQUIPOS = {
  /** Equipos activos o pendientes que puede tener a la vez un jugador */
  MAX_POR_JUGADOR: 20,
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
  /** Beta cerrada: mientras sea false, solo crean torneos las cuentas autorizadas */
  CREACION_ABIERTA: process.env.TORNEOS_CREACION_ABIERTA === "true",
  /** Límites del torneo "de bar", el que puede crear cualquier cuenta */
  BAR: { MAX_PAREJAS: 32, MAX_MESAS: 4, MAX_COLABORADORES: 1 },
  /** Minutos que tiene la pareja rival para confirmar o rechazar un resultado */
  PLAZO_CONFIRMACION_MIN: 5,
  /** Tiempo máximo que una operación reserva el torneo para sí */
  BLOQUEO_MS: 10_000,
} as const;
