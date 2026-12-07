import { PARTIDAS } from "@/config/partidas";

const TIME_ZONE = "Europe/Madrid";

// Intl conoce los cambios de hora de verano/invierno: no se hace aritmética a mano.
const hourFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE,
  hour: "2-digit",
  hourCycle: "h23",
});
const dayKeyFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const timeFormat = new Intl.DateTimeFormat("es-ES", {
  timeZone: TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const weekdayFormat = new Intl.DateTimeFormat("es-ES", {
  timeZone: TIME_ZONE,
  weekday: "short",
});

/** Hora del día (0-23) en Madrid */
const hour = (d: Date) => Number(hourFormat.format(d));

/** Día natural en Madrid, "YYYY-MM-DD": clave del tope diario de avisos */
const dayKey = (d: Date) => dayKeyFormat.format(d);

/**
 * Si es horario de silencio. El tramo puede cruzar la medianoche (23 → 9).
 * Con `from === until` el silencio queda desactivado.
 */
const isQuietHours = (
  d: Date,
  from: number = PARTIDAS.QUIET_FROM_H,
  until: number = PARTIDAS.QUIET_UNTIL_H
) => {
  if (from === until) return false;
  const h = hour(d);
  return from < until ? h >= from && h < until : h >= from || h < until;
};

/** "hoy 19:30", "mañana 19:30" o "vie 19:30", en hora de Madrid */
const describeWhen = (target: Date, now: Date) => {
  const time = timeFormat.format(target);
  const targetDay = dayKey(target);
  if (targetDay === dayKey(now)) return `hoy ${time}`;
  if (targetDay === dayKey(new Date(now.getTime() + 24 * 60 * 60 * 1000))) {
    return `mañana ${time}`;
  }
  return `${weekdayFormat.format(target).replace(".", "")} ${time}`;
};

// Objeto (y no funciones sueltas) para poder sustituir el reloj en los tests
export const MadridTime = { hour, dayKey, isQuietHours, describeWhen };
