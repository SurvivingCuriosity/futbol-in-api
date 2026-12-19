/**
 * Crea en MongoDB los índices declarados en los modelos (autoIndex está desactivado).
 *
 *   npm run db:indexes            → solo informa: duplicados e índices que faltan
 *   npm run db:indexes -- --apply → además crea los índices que faltan
 *
 * Nunca borra índices. La base de datos es la del entorno actual (NODE_ENV),
 * igual que al arrancar la API.
 */
import { connectDB, disconnectDB } from "@/config/db";
import { DEVELOPMENT } from "@/config";
import { DispositivoModel, SuscripcionWebModel } from "@/modules/Dispositivos/dispositivo.model";
import { EquipoModel } from "@/modules/Equipos/equipo.model";
import { FutbolinModel } from "@/modules/Futbolines/futbolin.model";
import { BloqueoModel } from "@/modules/Moderacion/bloqueo.model";
import { ReporteModel } from "@/modules/Moderacion/reporte.model";
import { NotifCuotaModel } from "@/modules/Notificaciones/notificacion.models";
import { MensajeModel } from "@/modules/Partidas/mensaje.model";
import { PartidaModel } from "@/modules/Partidas/partida.model";
import {
  ParejaTorneoModel,
  PartidoTorneoModel,
  TorneoEventoModel,
  TorneoModel,
} from "@/modules/Torneos/torneo.models";
import { MunicipioGeoModel } from "@/modules/Zona/municipioGeo.model";
import { USERNAME_COLLATION, UserModel } from "@/modules/User/user.model";
import mongoose from "mongoose";

const APPLY = process.argv.includes("--apply");

/** Modelos cuyos índices se sincronizan. Añadir aquí cada modelo nuevo. */
const MODELS: mongoose.Model<any>[] = [
  UserModel,
  FutbolinModel,
  MunicipioGeoModel,
  DispositivoModel,
  SuscripcionWebModel,
  PartidaModel,
  MensajeModel,
  BloqueoModel,
  ReporteModel,
  NotifCuotaModel,
  EquipoModel,
  TorneoModel,
  ParejaTorneoModel,
  PartidoTorneoModel,
  TorneoEventoModel,
];

type Duplicate = { _id: unknown; ids: unknown[]; count: number };

/** Duplicados que impedirían crear los índices únicos de usuarios */
const findDuplicateUsers = async () => {
  const byEmail = await UserModel.aggregate<Duplicate>([
    { $group: { _id: "$email", ids: { $push: "$_id" }, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
  ]);

  const byName = await UserModel.aggregate<Duplicate>(
    [
      { $match: { name: { $type: "string" } } },
      { $group: { _id: "$name", ids: { $push: "$_id" }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ],
    { collation: USERNAME_COLLATION }
  );

  return { byEmail, byName };
};

const printDuplicates = (title: string, list: Duplicate[]) => {
  if (list.length === 0) return;
  console.log(`\n⚠️  ${title}: ${list.length}`);
  for (const d of list) {
    console.log(`   "${String(d._id)}" → ${d.ids.map(String).join(", ")}`);
  }
};

const main = async () => {
  await connectDB();
  const { host, name } = mongoose.connection;
  console.log(
    `Base de datos: ${name} @ ${host} (${DEVELOPMENT ? "desarrollo" : "PRODUCCIÓN"})`
  );
  console.log(APPLY ? "Modo: aplicar cambios" : "Modo: solo informar");

  const { byEmail, byName } = await findDuplicateUsers();
  printDuplicates("Emails duplicados", byEmail);
  printDuplicates("Nombres de usuario duplicados", byName);
  const hasDuplicates = byEmail.length > 0 || byName.length > 0;

  let pending = 0;
  for (const model of MODELS) {
    const { toCreate, toDrop } = await model.diffIndexes();
    console.log(`\n${model.modelName}`);
    console.log(`   faltan: ${toCreate.length ? JSON.stringify(toCreate) : "ninguno"}`);
    if (toDrop.length) {
      console.log(`   sobran (no se borran): ${JSON.stringify(toDrop)}`);
    }
    pending += toCreate.length;

    if (!APPLY || toCreate.length === 0) continue;

    if (model === UserModel && hasDuplicates) {
      console.log("   ⏭️  omitido: resuelve antes los duplicados de usuarios");
      process.exitCode = 1;
      continue;
    }

    await model.createIndexes();
    console.log("   ✅ índices creados");
  }

  if (!APPLY && pending > 0) {
    console.log("\nEjecuta `npm run db:indexes -- --apply` para crearlos.");
  }
};

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => disconnectDB());
