/**
 * Límites y tiempos de la funcionalidad de partidas. Todos se pueden ajustar
 * con variables de entorno sin tocar código.
 */
const num = (name: string, fallback: number) => {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
};

export const PARTIDAS = {
  /** Partidas activas que puede tener a la vez un mismo creador */
  MAX_ACTIVE_PER_CREATOR: num("PARTIDAS_MAX_ACTIVE", 2),
  /** Partidas que puede crear un usuario en 24 horas */
  MAX_CREATED_PER_DAY: num("PARTIDAS_MAX_CREATED_PER_DAY", 6),
  /** Tope de participantes (contando al creador) en una partida abierta */
  OPEN_MATCH_MAX_PLAYERS: num("PARTIDAS_OPEN_MAX_PLAYERS", 30),

  /** Minutos tras el inicio durante los que aún se admite gente */
  JOIN_WINDOW_IMMEDIATE_MIN: num("PARTIDAS_JOIN_WINDOW_IMMEDIATE_MIN", 90),
  JOIN_WINDOW_SCHEDULED_MIN: num("PARTIDAS_JOIN_WINDOW_SCHEDULED_MIN", 30),
  /** Minutos tras el inicio a los que la partida se da por finalizada */
  DURATION_MIN: num("PARTIDAS_DURATION_MIN", 180),
  /** Minutos antes del inicio a los que se envía el recordatorio */
  REMINDER_MIN: num("PARTIDAS_REMINDER_MIN", 30),

  /** Avisos de "partida nueva en tu zona" por usuario y día */
  MAX_ZONE_PUSHES_PER_DAY: num("PARTIDAS_MAX_ZONE_PUSHES_PER_DAY", 3),
  /** Silencio nocturno (hora de Madrid): sin avisos de zona entre estas horas */
  QUIET_FROM_H: num("PARTIDAS_QUIET_FROM_H", 23),
  QUIET_UNTIL_H: num("PARTIDAS_QUIET_UNTIL_H", 9),

  /** Mensajes de chat por usuario, partida y minuto */
  MAX_MESSAGES_PER_MIN: num("PARTIDAS_MAX_MESSAGES_PER_MIN", 20),
  /** Segundos mínimos entre dos avisos de chat al mismo usuario y partida */
  CHAT_PUSH_INTERVAL_S: num("PARTIDAS_CHAT_PUSH_INTERVAL_S", 60),

  /** Reportes que puede enviar un usuario en 24 horas */
  MAX_REPORTS_PER_DAY: num("PARTIDAS_MAX_REPORTS_PER_DAY", 10),
  /** Reportes de usuarios distintos que ocultan un contenido hasta revisarlo */
  REPORTS_TO_HIDE: num("PARTIDAS_REPORTS_TO_HIDE", 3),
  /** Cambios de zona por usuario en 24 horas */
  MAX_ZONE_CHANGES_PER_DAY: num("PARTIDAS_MAX_ZONE_CHANGES_PER_DAY", 20),
} as const;
