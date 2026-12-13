import { PARTIDAS } from "@/config/partidas";
import { DispositivoModel } from "@/modules/Dispositivos/dispositivo.model";
import { FanoutService } from "@/modules/Notificaciones/fanout.service";
import { NotificacionService } from "@/modules/Notificaciones/notificacion.service";
import { PartidaTexts } from "@/modules/Notificaciones/partida.texts";
import { PartidaDoc, PartidaModel } from "@/modules/Partidas/partida.model";
import { TorneoService } from "@/modules/Torneos/torneo.service";
import { UserModel } from "@/modules/User/user.model";
import {
  EstadoPartidaGuardado,
  TipoInicioPartida,
  TipoNotificacion,
} from "futbol-in-core/enum";

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const BATCH = 200;
/** Un dispositivo que no abre la app en este tiempo se da de baja */
const DEVICE_MAX_IDLE_DAYS = 180;
/** Con menos de 2 personas no hubo partida: no cuenta como jugada */
const MIN_PLAYERS_TO_COUNT = 2;

/**
 * Cierra las partidas cuya hora de fin ya pasó y suma una "partida jugada" a
 * sus participantes.
 *
 * Cada partida se reserva con una actualización condicional, así que dos
 * ejecuciones simultáneas no la cuentan dos veces. Si el proceso muriera justo
 * entre cerrar la partida y sumar el contador, esa partida no se contaría: se
 * prefiere perder un punto de un contador informativo a contarlo dos veces.
 */
const finalizarPartidas = async (now: Date) => {
  const due = await PartidaModel.find(
    { estado: EstadoPartidaGuardado.ACTIVA, finAt: { $lte: now } },
    { _id: 1 }
  )
    .limit(BATCH)
    .lean();

  let finalizadas = 0;
  let contadas = 0;
  for (const { _id } of due) {
    const claimed = await PartidaModel.findOneAndUpdate(
      { _id, estado: EstadoPartidaGuardado.ACTIVA, finAt: { $lte: now } },
      { $set: { estado: EstadoPartidaGuardado.FINALIZADA, finalizadaAt: now } },
      { new: true }
    ).lean<PartidaDoc | null>();
    if (!claimed) continue;
    finalizadas++;

    if (claimed.numParticipantes >= MIN_PLAYERS_TO_COUNT) {
      await UserModel.updateMany(
        { _id: { $in: claimed.participantes.map((p) => p.userId) } },
        { $inc: { partidasJugadas: 1 } }
      );
      contadas++;
    }
  }
  return { finalizadas, contadas };
};

/** Recordatorio a todos los apuntados poco antes de una partida programada */
const enviarRecordatorios = async (now: Date) => {
  const due = await PartidaModel.find(
    {
      estado: EstadoPartidaGuardado.ACTIVA,
      tipoInicio: TipoInicioPartida.PROGRAMADA,
      "notif.recordatorioAt": null,
      inicio: {
        $gt: now,
        $lte: new Date(now.getTime() + PARTIDAS.REMINDER_MIN * MIN),
      },
    },
    { _id: 1 }
  )
    .limit(BATCH)
    .lean();

  let enviados = 0;
  for (const { _id } of due) {
    const claimed = await PartidaModel.findOneAndUpdate(
      { _id, estado: EstadoPartidaGuardado.ACTIVA, "notif.recordatorioAt": null },
      { $set: { "notif.recordatorioAt": now } },
      { new: true }
    ).lean<PartidaDoc | null>();
    if (!claimed) continue;

    const minutos = Math.max(
      1,
      Math.round((claimed.inicio.getTime() - now.getTime()) / MIN)
    );
    await NotificacionService.enviarSinFallar(
      claimed.participantes.map((p) => p.userId),
      {
        tipo: TipoNotificacion.PARTIDA_RECORDATORIO,
        partidaId: String(claimed._id),
        ...PartidaTexts.recordatorio(claimed, minutos),
      }
    );
    enviados++;
  }
  return { enviados };
};

/** Avisos de zona que quedaron pendientes, diferidos por la noche o a medias */
const enviarAvisosPendientes = async (now: Date) => {
  const ids = await FanoutService.findPendingIds(now);
  let enviados = 0;
  for (const id of ids) {
    const res = await FanoutService.run(id, now);
    enviados += res.enviados;
  }
  return { revisadas: ids.length, enviados };
};

const limpiarDispositivos = async (now: Date) => {
  const res = await DispositivoModel.deleteMany({
    lastSeenAt: { $lt: new Date(now.getTime() - DEVICE_MAX_IDLE_DAYS * DAY) },
  });
  return { eliminados: res.deletedCount };
};

/**
 * Trabajo periódico (cada 5 minutos). Cada paso es independiente: si uno
 * falla, los demás se ejecutan y el fallo queda en el resultado y en el log.
 * Es seguro ejecutarlo dos veces a la vez.
 */
const tick = async (now = new Date()) => {
  const steps = {
    partidas: () => finalizarPartidas(now),
    recordatorios: () => enviarRecordatorios(now),
    avisosZona: () => enviarAvisosPendientes(now),
    dispositivos: () => limpiarDispositivos(now),
    torneos: () => TorneoService.confirmarVencidos(now),
  };

  const result: Record<string, unknown> = {};
  const errores: string[] = [];
  for (const [name, step] of Object.entries(steps)) {
    try {
      result[name] = await step();
    } catch (err) {
      console.error(`[cron] Error en el paso "${name}":`, err);
      errores.push(name);
    }
  }
  return { ...result, errores };
};

export const CronService = { tick };
