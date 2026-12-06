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
import { FutbolinModel } from "@/modules/Futbolines/futbolin.model";
import { USERNAME_COLLATION, UserModel } from "@/modules/User/user.model";
import mongoose from "mongoose";

const APPLY = process.argv.includes("--apply");

/** Modelos cuyos índices se sincronizan. Añadir aquí cada modelo nuevo. */
const MODELS: mongoose.Model<any>[] = [UserModel, FutbolinModel];

type Duplicado = { _id: unknown; ids: unknown[]; count: number };

/** Duplicados que impedirían crear los índices únicos de usuarios */
const buscarDuplicadosUsuarios = async () => {
  const porEmail = await UserModel.aggregate<Duplicado>([
    { $group: { _id: "$email", ids: { $push: "$_id" }, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
  ]);

  const porNombre = await UserModel.aggregate<Duplicado>(
    [
      { $match: { name: { $type: "string" } } },
      { $group: { _id: "$name", ids: { $push: "$_id" }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ],
    { collation: USERNAME_COLLATION }
  );

  return { porEmail, porNombre };
};

const imprimirDuplicados = (titulo: string, lista: Duplicado[]) => {
  if (lista.length === 0) return;
  console.log(`\n⚠️  ${titulo}: ${lista.length}`);
  for (const d of lista) {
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

  const { porEmail, porNombre } = await buscarDuplicadosUsuarios();
  imprimirDuplicados("Emails duplicados", porEmail);
  imprimirDuplicados("Nombres de usuario duplicados", porNombre);
  const hayDuplicados = porEmail.length > 0 || porNombre.length > 0;

  let pendientes = 0;
  for (const model of MODELS) {
    const { toCreate, toDrop } = await model.diffIndexes();
    console.log(`\n${model.modelName}`);
    console.log(`   faltan: ${toCreate.length ? JSON.stringify(toCreate) : "ninguno"}`);
    if (toDrop.length) {
      console.log(`   sobran (no se borran): ${JSON.stringify(toDrop)}`);
    }
    pendientes += toCreate.length;

    if (!APPLY || toCreate.length === 0) continue;

    if (model === UserModel && hayDuplicados) {
      console.log("   ⏭️  omitido: resuelve antes los duplicados de usuarios");
      process.exitCode = 1;
      continue;
    }

    await model.createIndexes();
    console.log("   ✅ índices creados");
  }

  if (!APPLY && pendientes > 0) {
    console.log("\nEjecuta `npm run db:indexes -- --apply` para crearlos.");
  }
};

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => disconnectDB());
