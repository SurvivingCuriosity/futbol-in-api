import { TorneoService } from "@/modules/Torneos/torneo.service";
import { PARTIDAS } from "@/config/partidas";
import { getAvatarUrl } from "@/infra/gcp_storage.service";
import { DispositivoService } from "@/modules/Dispositivos/dispositivo.service";
import { MensajeModel } from "@/modules/Partidas/mensaje.model";
import { PartidaCleanup } from "@/modules/Partidas/partida.cleanup";
import { PartidaModel } from "@/modules/Partidas/partida.model";
import { PartidaService } from "@/modules/Partidas/partida.service";
import { UserDoc, UserModel } from "@/modules/User/user.model";
import { ApiError, apiError } from "@/utils/ApiError";
import { isElevatedRole } from "@/utils/authz";
import {
  AccionReporte,
  EstadoPartidaGuardado,
  EstadoReporte,
  MotivoReporte,
  TipoObjetivoReporte,
} from "futbol-in-core/enum";
import {
  AdminReportesQuery,
  CrearReporteBody,
  ResolverReporteBody,
} from "futbol-in-core/schemas";
import { ReporteDTO, UsuarioBloqueadoDTO } from "futbol-in-core/types";
import { FilterQuery, Types } from "mongoose";
import { BloqueoModel } from "./bloqueo.model";
import { ReporteDoc, ReporteModel } from "./reporte.model";

const DAY = 24 * 60 * 60 * 1000;
const oid = (id: string | Types.ObjectId) => new Types.ObjectId(String(id));

const userNotFound = () => new ApiError(404, "Usuario no encontrado");

/* ───────────────────────── Reportes ───────────────────────── */

type Target = {
  targetUserId: Types.ObjectId;
  partidaId: Types.ObjectId | null;
  snapshot: string | null;
};

/** Comprueba que lo reportado existe y que quien reporta puede verlo */
const resolveTarget = async (
  user: UserDoc,
  body: CrearReporteBody
): Promise<Target> => {
  const viewer = { id: String(user._id), role: user.role };

  if (body.targetType === TipoObjetivoReporte.PARTIDA) {
    const partida = await PartidaService.loadVisible(body.targetId, viewer);
    return {
      targetUserId: partida.creadorId,
      partidaId: partida._id,
      snapshot: partida.nota || null,
    };
  }

  if (body.targetType === TipoObjetivoReporte.MENSAJE) {
    const mensaje = await MensajeModel.findById(body.targetId).lean();
    const partida = mensaje
      ? await PartidaModel.findById(mensaje.partidaId).lean()
      : null;
    // Solo se puede reportar un mensaje de un chat en el que se participa
    const participa = partida?.participantes.some(
      (p) => String(p.userId) === viewer.id
    );
    if (!mensaje || !partida || !participa) {
      throw apiError(404, "No se encontró el mensaje", "MENSAJE_NO_ENCONTRADO");
    }
    return {
      targetUserId: mensaje.autorId,
      partidaId: partida._id,
      snapshot: mensaje.texto,
    };
  }

  const target = await UserModel.findById(body.targetId, { name: 1 }).lean();
  if (!target) throw userNotFound();
  return { targetUserId: target._id, partidaId: null, snapshot: null };
};

/** Oculta el contenido (o lo vuelve a mostrar) mientras un administrador lo revisa */
const setHidden = async (
  targetType: string,
  targetId: Types.ObjectId,
  hidden: boolean
) => {
  if (targetType === TipoObjetivoReporte.PARTIDA) {
    await PartidaModel.updateOne({ _id: targetId }, { $set: { oculta: hidden } });
  } else if (targetType === TipoObjetivoReporte.MENSAJE) {
    await MensajeModel.updateOne(
      { _id: targetId },
      { $set: { eliminado: hidden } }
    );
  }
};

const crearReporte = async (
  user: UserDoc,
  body: CrearReporteBody,
  now = new Date()
) => {
  const target = await resolveTarget(user, body);
  if (String(target.targetUserId) === String(user._id)) {
    throw apiError(400, "No puedes reportarte a ti mismo", "ACCION_INVALIDA");
  }

  const key = {
    reporterId: user._id,
    targetType: body.targetType,
    targetId: oid(body.targetId),
  };
  // Reportar dos veces lo mismo no hace nada (ni gasta el límite diario)
  if (await ReporteModel.exists(key)) return;

  const hoy = await ReporteModel.countDocuments({
    reporterId: user._id,
    createdAt: { $gt: new Date(now.getTime() - DAY) },
  });
  if (hoy >= PARTIDAS.MAX_REPORTS_PER_DAY) {
    throw apiError(
      429,
      "Has enviado demasiados reportes hoy. Inténtalo mañana.",
      "LIMITE_REPORTES"
    );
  }

  try {
    await ReporteModel.create({
      ...key,
      ...target,
      motivo: body.motivo,
      texto: body.texto || null,
    });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) return;
    throw err;
  }

  // Varios usuarios distintos reportando lo mismo lo ocultan hasta que se revise
  if (body.targetType !== TipoObjetivoReporte.USUARIO) {
    const pendientes = await ReporteModel.countDocuments({
      targetType: body.targetType,
      targetId: key.targetId,
      estado: EstadoReporte.PENDIENTE,
    });
    if (pendientes >= PARTIDAS.REPORTS_TO_HIDE) {
      await setHidden(body.targetType, key.targetId, true);
    }
  }
};

/* ───────────────────────── Bloqueos ───────────────────────── */

const bloquear = async (userId: string, targetUserId: string) => {
  if (userId === targetUserId) {
    throw apiError(400, "No puedes bloquearte a ti mismo", "ACCION_INVALIDA");
  }
  if (!(await UserModel.exists({ _id: targetUserId }))) throw userNotFound();

  await BloqueoModel.updateOne(
    { blockerId: oid(userId), blockedId: oid(targetUserId) },
    { $setOnInsert: { blockerId: oid(userId), blockedId: oid(targetUserId) } },
    { upsert: true }
  );

  // Dejan de coincidir también en las partidas en las que ya estaban juntos
  await PartidaCleanup.removeFromJoined(userId, { createdBy: targetUserId });
  await PartidaCleanup.removeFromJoined(targetUserId, { createdBy: userId });
};

const desbloquear = async (userId: string, targetUserId: string) => {
  await BloqueoModel.deleteOne({
    blockerId: oid(userId),
    blockedId: oid(targetUserId),
  });
};

/** Usuarios que he bloqueado yo (no los que me han bloqueado a mí) */
const listarBloqueados = async (
  userId: string
): Promise<UsuarioBloqueadoDTO[]> => {
  const bloqueos = await BloqueoModel.find({ blockerId: oid(userId) })
    .sort({ _id: -1 })
    .lean();
  const users = await UserModel.find(
    { _id: { $in: bloqueos.map((b) => b.blockedId) } },
    { name: 1, imagen: 1 }
  ).lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));

  return Promise.all(
    bloqueos.map(async (b) => {
      const u = byId.get(String(b.blockedId));
      return {
        id: String(b.blockedId),
        name: u?.name ?? "Usuario eliminado",
        imagen: await getAvatarUrl(u?.imagen),
      };
    })
  );
};

/* ───────────────────────── Suspensión ───────────────────────── */

const suspender = async (
  targetUserId: string,
  motivo: string,
  admin: { id: string },
  now = new Date()
) => {
  if (targetUserId === admin.id) {
    throw apiError(400, "No puedes suspender tu propia cuenta", "ACCION_INVALIDA");
  }
  const target = await UserModel.findById(targetUserId).lean<UserDoc | null>();
  if (!target) throw userNotFound();
  if (isElevatedRole(target.role)) {
    throw apiError(
      403,
      "No se puede suspender a un administrador",
      "ACCION_INVALIDA"
    );
  }

  await UserModel.updateOne(
    { _id: target._id },
    {
      $set: {
        suspendido: true,
        suspension: { motivo, por: oid(admin.id), at: now },
      },
    }
  );

  // Deja de participar y de recibir avisos de inmediato
  await PartidaCleanup.cancelActiveCreatedBy(
    target._id,
    admin.id,
    "Un administrador",
    now
  );
  await PartidaCleanup.removeFromJoined(target._id, { now });
  await TorneoService.retirarCuenta(target._id);
  await DispositivoService.deleteByUser(String(target._id));
};

const reactivar = async (targetUserId: string) => {
  const res = await UserModel.updateOne(
    { _id: targetUserId },
    { $set: { suspendido: false }, $unset: { suspension: "" } }
  );
  if (res.matchedCount === 0) throw userNotFound();
};

/* ───────────────────────── Panel de administración ───────────────────────── */

const toDTOs = async (docs: ReporteDoc[]): Promise<ReporteDTO[]> => {
  const ids = new Set<string>();
  for (const d of docs) {
    ids.add(String(d.reporterId));
    ids.add(String(d.targetUserId));
  }
  const users = await UserModel.find(
    { _id: { $in: [...ids] } },
    { name: 1, suspendido: 1 }
  ).lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  const name = (id: unknown) => byId.get(String(id))?.name ?? "Usuario eliminado";

  return docs.map((d) => ({
    id: String(d._id),
    reporterId: String(d.reporterId),
    reporterName: name(d.reporterId),
    targetType: d.targetType as TipoObjetivoReporte,
    targetId: String(d.targetId),
    targetUserId: String(d.targetUserId),
    targetUserName: name(d.targetUserId),
    targetUserSuspendido: !!byId.get(String(d.targetUserId))?.suspendido,
    partidaId: d.partidaId ? String(d.partidaId) : null,
    motivo: d.motivo as MotivoReporte,
    texto: d.texto ?? null,
    snapshot: d.snapshot ?? null,
    estado: d.estado as EstadoReporte,
    createdAt: d.createdAt.toISOString(),
  }));
};

const listarReportes = async (
  query: AdminReportesQuery
): Promise<ReporteDTO[]> => {
  const filter: FilterQuery<ReporteDoc> = { estado: query.estado };
  if (query.before) filter._id = { $lt: oid(query.before) };

  const docs = await ReporteModel.find(filter)
    .sort({ _id: -1 })
    .limit(query.limit)
    .lean<ReporteDoc[]>();
  return toDTOs(docs);
};

/** Retira definitivamente el contenido reportado */
const removeContent = async (
  reporte: ReporteDoc,
  admin: { id: string },
  now: Date
) => {
  if (reporte.targetType === TipoObjetivoReporte.MENSAJE) {
    await MensajeModel.updateOne(
      { _id: reporte.targetId },
      { $set: { eliminado: true } }
    );
    return;
  }
  if (reporte.targetType === TipoObjetivoReporte.PARTIDA) {
    await PartidaModel.updateOne(
      { _id: reporte.targetId },
      {
        $set: {
          oculta: true,
          estado: EstadoPartidaGuardado.CANCELADA,
          canceladaAt: now,
          canceladaPor: oid(admin.id),
        },
      }
    );
    return;
  }
  throw apiError(
    400,
    "Un reporte sobre un usuario no tiene contenido que eliminar: descártalo o suspende la cuenta",
    "ACCION_INVALIDA"
  );
};

const resolverReporte = async (
  reporteId: string,
  body: ResolverReporteBody,
  admin: { id: string },
  now = new Date()
): Promise<ReporteDTO> => {
  const reporte = await ReporteModel.findById(reporteId).lean<ReporteDoc | null>();
  if (!reporte) {
    throw apiError(404, "No se encontró el reporte", "REPORTE_NO_ENCONTRADO");
  }
  if (reporte.estado !== EstadoReporte.PENDIENTE) {
    throw apiError(409, "Este reporte ya está resuelto", "REPORTE_RESUELTO");
  }

  if (body.accion === AccionReporte.DESCARTAR) {
    // Si se había ocultado por acumulación de reportes, vuelve a mostrarse
    await setHidden(reporte.targetType, reporte.targetId, false);
  } else if (body.accion === AccionReporte.ELIMINAR_CONTENIDO) {
    await removeContent(reporte, admin, now);
  } else {
    if (reporte.targetType !== TipoObjetivoReporte.USUARIO) {
      await removeContent(reporte, admin, now);
    }
    await suspender(
      String(reporte.targetUserId),
      body.nota || `Reporte: ${reporte.motivo}`,
      admin,
      now
    );
  }

  // La decisión vale para todos los reportes pendientes sobre lo mismo
  const estado =
    body.accion === AccionReporte.DESCARTAR
      ? EstadoReporte.DESCARTADO
      : EstadoReporte.RESUELTO;
  await ReporteModel.updateMany(
    {
      targetType: reporte.targetType,
      targetId: reporte.targetId,
      estado: EstadoReporte.PENDIENTE,
    },
    {
      $set: {
        estado,
        resolucion: {
          accion: body.accion,
          nota: body.nota,
          por: oid(admin.id),
          at: now,
        },
      },
    }
  );

  const updated = await ReporteModel.findById(reporteId).lean<ReporteDoc>();
  return (await toDTOs([updated!]))[0];
};

export const ModeracionService = {
  crearReporte,
  bloquear,
  desbloquear,
  listarBloqueados,
  suspender,
  reactivar,
  listarReportes,
  resolverReporte,
};
