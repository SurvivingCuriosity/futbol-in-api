import { esFinal } from "@/modules/Torneos/motor/cuadro";
import { Partido } from "@/modules/Torneos/motor/tipos";
import { EquipoDoc } from "@/modules/Equipos/equipo.model";
import { ParejaDoc, ParejaTorneoModel, PartidoDoc, PartidoTorneoModel, TorneoDoc } from "@/modules/Torneos/torneo.models";
import { TipoNotificacion } from "futbol-in-core/enum";
import { Types } from "mongoose";
import { NotificacionService } from "./notificacion.service";

/**
 * Avisos al móvil de torneos y equipos. Ninguna de estas funciones lanza: si
 * un aviso falla, la acción (llamar a la mesa, enviar el resultado…) ya está hecha.
 */
const cuentas = (p: ParejaDoc) => p.jugadores.flatMap((j) => (j.userId ? [j.userId as Types.ObjectId] : []));

/** Las dos parejas de un partido: `[la de parejaId, la otra]` */
const parejasDe = async (partido: PartidoDoc, parejaId: unknown) => {
  const parejas = await ParejaTorneoModel.find({ _id: { $in: [partido.parejaA, partido.parejaB] } });
  const esa = parejas.find((p) => String(p._id) === String(parejaId));
  const otra = parejas.find((p) => String(p._id) !== String(parejaId));
  return esa && otra ? ([esa, otra] as const) : null;
};

const destino = (torneo: TorneoDoc, partido: { _id: unknown }) => ({
  torneoId: String(torneo._id),
  partidoId: String(partido._id),
});

/** "Te toca": a los jugadores con cuenta de cada partido que acaba de recibir mesa */
const teToca = async (torneo: TorneoDoc, partidoIds: string[]) => {
  const partidos = await PartidoTorneoModel.find({ _id: { $in: partidoIds } });
  for (const partido of partidos) {
    const parejas = await parejasDe(partido, partido.parejaA);
    if (!parejas) continue;
    const delCuadro = await PartidoTorneoModel.find({ torneoId: torneo._id, categoriaId: partido.categoriaId, fase: "cuadro" }, { fase: 1, ronda: 1 }).lean();
    const final = esFinal({ id: partido.clave, fase: partido.fase as Partido["fase"], ronda: partido.ronda, cuadro: (partido.cuadro as Partido["cuadro"]) ?? undefined }, delCuadro as Pick<Partido, "fase" | "ronda">[]);
    const que = final ? "🏆 Te toca jugar la final" : "Te toca jugar";
    for (const [mia, rival] of [parejas, [parejas[1], parejas[0]] as const]) {
      await NotificacionService.enviarSinFallar(cuentas(mia), {
        tipo: TipoNotificacion.TORNEO_TE_TOCA,
        // Con una sola mesa no hay nada que decir: es obvio cuál es
        title: torneo.mesas.length > 1 ? `${que} · Mesa ${partido.mesa}` : que,
        body: `Contra ${rival.nombre} · ${torneo.nombre}`,
        ...destino(torneo, partido),
      });
    }
  }
};

/** "Confirma el resultado": a la pareja rival de la que lo envió */
const confirmar = async (torneo: TorneoDoc, partido: PartidoDoc, envia: ParejaDoc) => {
  const parejas = await parejasDe(partido, envia._id);
  if (!parejas) return;
  const rival = parejas[1];
  // Los goles de quien recibe el aviso van primero
  const rivalEsA = String(partido.parejaA) === String(rival._id);
  const marcador = partido.juegos.map((j) => (rivalEsA ? `${j.a}-${j.b}` : `${j.b}-${j.a}`)).join(", ");
  if (!cuentas(rival).length) {
    // La pareja rival no tiene ninguna cuenta: lo revisa quien lleva el torneo. Si nadie responde, se da por bueno a su plazo.
    const suyo = partido.juegos.map((j) => (rivalEsA ? `${j.b}-${j.a}` : `${j.a}-${j.b}`)).join(", ");
    await NotificacionService.enviarSinFallar(
      [torneo.creadorId as Types.ObjectId, ...torneo.colaboradores.map((c) => c.userId as Types.ObjectId)],
      {
        tipo: TipoNotificacion.TORNEO_CONFIRMAR,
        title: "Confirma un resultado",
        body: `${envia.nombre} dice ${suyo} contra ${rival.nombre}, que no tiene cuenta`,
        ...destino(torneo, partido),
      }
    );
    return;
  }
  await NotificacionService.enviarSinFallar(cuentas(rival), {
    tipo: TipoNotificacion.TORNEO_CONFIRMAR,
    title: "Confirma el resultado",
    body: `${envia.nombre} dice que habéis quedado ${marcador}`,
    ...destino(torneo, partido),
  });
};

/** "Resultado rechazado": a la pareja que lo había enviado */
const rechazado = async (torneo: TorneoDoc, partido: PartidoDoc, rechaza: ParejaDoc) => {
  const parejas = await parejasDe(partido, rechaza._id);
  if (!parejas) return;
  await NotificacionService.enviarSinFallar(cuentas(parejas[1]), {
    tipo: TipoNotificacion.TORNEO_RESULTADO_RECHAZADO,
    title: "Resultado rechazado",
    body: `${rechaza.nombre} no está de acuerdo. Lo resuelve quien organiza.`,
    ...destino(torneo, partido),
  });
};

// shortcut: estos dos avisos usan tipos que ya existen (nadie lee el tipo, solo decide el canal);
// cuando se publique futbol-in-core con tipos propios, cambiarlos aquí.
/** "Piden plaza": a quien organiza un torneo en el que se entra con su aprobación */
const solicitud = (torneo: TorneoDoc, pareja: ParejaDoc) =>
  NotificacionService.enviarSinFallar(
    [
      torneo.creadorId as Types.ObjectId,
      ...torneo.colaboradores.filter((c) => c.rol === "organizador").map((c) => c.userId as Types.ObjectId),
    ],
    {
      tipo: TipoNotificacion.TORNEO_CONFIRMAR,
      title: `${pareja.nombre} pide plaza`,
      body: `${torneo.nombre} · Entra para aceptar o rechazar`,
      torneoId: String(torneo._id),
    }
  );

/** "Ya estáis dentro": a la pareja que acaban de aceptar */
const aceptada = (torneo: TorneoDoc, pareja: ParejaDoc) =>
  NotificacionService.enviarSinFallar(cuentas(pareja), {
    tipo: TipoNotificacion.TORNEO_TE_TOCA,
    title: "Ya estáis dentro",
    body: torneo.nombre,
    torneoId: String(torneo._id),
  });

/** A quien acaban de invitar a un equipo */
const equipoInvitacion = (equipo: EquipoDoc, creador: string) => {
  const invitado = equipo.jugadores[1]?.userId;
  if (!invitado) return Promise.resolve(0);
  return NotificacionService.enviarSinFallar([invitado as Types.ObjectId], {
    tipo: TipoNotificacion.EQUIPO_INVITACION,
    title: `${creador} te invita a su equipo`,
    body: `${equipo.nombre} · Entra para aceptar o rechazar`,
    equipoId: String(equipo._id),
  });
};

/** Un fallo al leer lo necesario para avisar tampoco debe tumbar la acción */
const sinFallar = <A extends unknown[]>(nombre: string, fn: (...a: A) => Promise<unknown>) =>
  async (...a: A) => {
    try {
      await fn(...a);
    } catch (err) {
      console.error(`[notifier] ${nombre}:`, err);
    }
  };

export const TorneoNotifier = {
  teToca: sinFallar("te toca", teToca),
  confirmar: sinFallar("confirmar resultado", confirmar),
  rechazado: sinFallar("resultado rechazado", rechazado),
  equipoInvitacion: sinFallar("invitación a equipo", equipoInvitacion),
  solicitud: sinFallar("solicitud de plaza", solicitud),
  aceptada: sinFallar("pareja aceptada", aceptada),
};
