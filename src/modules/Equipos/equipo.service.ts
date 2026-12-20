import { falloAlmacenamiento } from "@/utils/almacenamiento";
import { TorneoNotifier } from "@/modules/Notificaciones/torneo.notifier";
import { TorneoService } from "@/modules/Torneos/torneo.service";
import { EQUIPOS } from "@/config/torneos";
import { bucket, getAvatarUrl } from "@/infra/gcp_storage.service";
import { BloqueoService } from "@/modules/Moderacion/bloqueo.service";
import { USERNAME_COLLATION, UserDoc, UserModel } from "@/modules/User/user.model";
import { apiError } from "@/utils/ApiError";
import { randomBytes } from "node:crypto";
import { v4 as uuidv4 } from "uuid";
import { EquipoDoc, EquipoModel, EstadoEquipo } from "./equipo.model";
import { CrearEquipoBody, EditarEquipoBody } from "./equipo.schemas";

const VIVOS = [EstadoEquipo.PENDIENTE, EstadoEquipo.ACTIVO];
/** Equipo que ya juega con un compañero que aún no tiene cuenta */
const SIN_CUENTA = { estado: EstadoEquipo.ACTIVO, tokenUnion: { $type: "string" } };
/** Equipos a los que se puede entrar con su código: los que esperan compañero y los que lo tienen sin cuenta */
const conCodigo = (token: string) => ({ tokenUnion: token, estado: { $in: VIVOS } });
const EXTENSION: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

const noEncontrado = () => apiError(404, "Equipo no encontrado", "EQUIPO_NO_ENCONTRADO");
const duplicado = () =>
  apiError(409, "Ya tienes un equipo con este compañero", "EQUIPO_DUPLICADO");
const esDuplicado = (err: unknown) => (err as { code?: number })?.code === 11000;

const parKey = (a: unknown, b: unknown) => [String(a), String(b)].sort().join(":");
const mio = (userId: unknown) => ({ "jugadores.userId": userId, estado: { $in: VIVOS } });

const toDTO = async (equipo: EquipoDoc, viewerId: unknown) => {
  const ids = equipo.jugadores.map((j) => j.userId).filter(Boolean);
  const users = await UserModel.find({ _id: { $in: ids } }, { name: 1, imagen: 1 }).lean();
  const pendiente = equipo.estado === EstadoEquipo.PENDIENTE;
  const soyCreador = String(equipo.jugadores[0].userId) === String(viewerId);

  return {
    id: String(equipo._id),
    nombre: equipo.nombre,
    color: equipo.color,
    fotoUrl: await getAvatarUrl(equipo.foto),
    estado: equipo.estado,
    jugadores: await Promise.all(
      equipo.jugadores.map(async (j) => {
        const user = users.find((u) => String(u._id) === String(j.userId));
        return {
          userId: j.userId ? String(j.userId) : null,
          nombre: user?.name ?? j.nombre,
          imagen: await getAvatarUrl(user?.imagen),
        };
      })
    ),
    soyCreador,
    /** El compañero invitado todavía tiene que aceptar o rechazar */
    pendienteDeMi:
      pendiente && !soyCreador && String(equipo.jugadores[1]?.userId) === String(viewerId),
    // El código de unión solo lo necesita quien enseña el QR: mientras falta el compañero o mientras no tiene cuenta
    ...(soyCreador && equipo.tokenUnion && { tokenUnion: equipo.tokenUnion }),
  };
};

/** El jugador con ese nombre de usuario, si se le puede invitar */
const companeroDe = async (user: UserDoc, nombre: string) => {
  const otro = await UserModel.findOne({ name: nombre })
    .collation(USERNAME_COLLATION)
    .lean<UserDoc | null>();
  if (otro && String(otro._id) === String(user._id)) {
    throw apiError(400, "No puedes hacer equipo contigo mismo", "EQUIPO_CONTIGO_MISMO");
  }
  // Mismo error si no existe que si hay un bloqueo: no se revela cuál es
  if (!otro || (await BloqueoService.existsBetween(user._id, otro._id))) {
    throw apiError(404, "No existe ningún jugador con ese nombre", "JUGADOR_NO_ENCONTRADO");
  }
  return { userId: otro._id, nombre: otro.name! };
};

const MAX_RESULTADOS = 8;

/** Jugadores cuyo nombre de usuario empieza por el texto, para elegir compañero */
const buscarJugadores = async (user: UserDoc, q: string) => {
  const excluidos = await BloqueoService.getExcludedUserIds(user._id);
  const users = await UserModel.find(
    {
      _id: { $nin: [user._id, ...excluidos] },
      name: { $regex: `^${literal(q)}`, $options: "i" },
      suspendido: { $ne: true },
    },
    { name: 1, imagen: 1 }
  )
    .sort({ name: 1 })
    .limit(MAX_RESULTADOS)
    .lean();
  return Promise.all(
    users.map(async (u) => ({ id: String(u._id), nombre: u.name!, imagen: await getAvatarUrl(u.imagen) }))
  );
};

const literal = (q: string) => q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Equipos activos cuyo nombre contiene el texto, o con un jugador que empieza por él; para apuntarlos a un torneo */
const buscar = async (user: UserDoc, q: string) => {
  const excluidos = await BloqueoService.getExcludedUserIds(user._id);
  const equipos = await EquipoModel.find({
    estado: EstadoEquipo.ACTIVO,
    "jugadores.userId": { $nin: excluidos },
    $or: [
      { nombre: { $regex: literal(q), $options: "i" } },
      { "jugadores.nombre": { $regex: `^${literal(q)}`, $options: "i" } },
    ],
  })
    .sort({ nombre: 1 })
    .limit(MAX_RESULTADOS);
  return Promise.all(
    equipos.map(async (e) => ({
      id: String(e._id),
      nombre: e.nombre,
      color: e.color,
      fotoUrl: await getAvatarUrl(e.foto),
      jugadores: e.jugadores.map((j) => ({ nombre: j.nombre })),
    }))
  );
};

/** Quien creó un equipo sin compañero invita a un jugador por su nombre de usuario */
const invitar = async (user: UserDoc, id: string, companero: string) => {
  const equipo = await EquipoModel.findOne({
    _id: id,
    estado: EstadoEquipo.PENDIENTE,
    "jugadores.0.userId": user._id,
  });
  if (!equipo) throw noEncontrado();
  if (equipo.jugadores[1]) {
    throw apiError(409, "Este equipo ya ha invitado a otra persona", "EQUIPO_CON_INVITADO");
  }
  const otro = await companeroDe(user, companero);

  try {
    // Condicional sobre "sin invitado": dos invitaciones a la vez no se pisan
    const actualizado = await EquipoModel.findOneAndUpdate(
      { _id: equipo._id, estado: EstadoEquipo.PENDIENTE, "jugadores.1": { $exists: false } },
      { $push: { jugadores: otro }, $set: { parKey: parKey(user._id, otro.userId) } },
      { new: true }
    );
    if (!actualizado) throw noEncontrado();
    await TorneoNotifier.equipoInvitacion(actualizado, user.name!);
    return toDTO(actualizado, user._id);
  } catch (err) {
    if (esDuplicado(err)) throw duplicado();
    throw err;
  }
};

const crear = async (user: UserDoc, { nombre, color, companero, companeroSinCuenta }: CrearEquipoBody) => {
  if ((await EquipoModel.countDocuments(mio(user._id))) >= EQUIPOS.MAX_POR_JUGADOR) {
    throw apiError(409, "Has llegado al máximo de equipos", "EQUIPO_LIMITE");
  }
  if (companeroSinCuenta && (await EquipoModel.countDocuments({ ...mio(user._id), ...SIN_CUENTA })) >= EQUIPOS.MAX_SIN_CUENTA) {
    throw apiError(409, "Ya tienes un equipo con un compañero sin cuenta. Cuando se una con su cuenta podrás crear otro.", "EQUIPO_SIN_CUENTA_LIMITE");
  }

  const jugadores: { userId?: unknown; nombre: string }[] = [{ userId: user._id, nombre: user.name! }];
  if (companero) jugadores.push(await companeroDe(user, companero));
  // Sin cuenta no hay a quién esperar: el equipo juega desde ya y conserva el código para que él ocupe su plaza
  if (companeroSinCuenta) jugadores.push({ nombre: companeroSinCuenta });

  try {
    const equipo = await EquipoModel.create({
      nombre,
      color,
      jugadores,
      tokenUnion: randomBytes(16).toString("base64url"),
      ...(companeroSinCuenta && { estado: EstadoEquipo.ACTIVO }),
      ...(jugadores[1]?.userId ? { parKey: parKey(user._id, jugadores[1].userId) } : {}),
    });
    await TorneoNotifier.equipoInvitacion(equipo, user.name!);
    return toDTO(equipo, user._id);
  } catch (err) {
    if (esDuplicado(err)) throw duplicado();
    throw err;
  }
};

const listar = async (user: UserDoc) => {
  const equipos = await EquipoModel.find(mio(user._id)).sort({ updatedAt: -1 });
  return Promise.all(equipos.map((e) => toDTO(e, user._id)));
};

const detalle = async (user: UserDoc, id: string) => {
  const equipo = await EquipoModel.findOne({ _id: id, ...mio(user._id) });
  if (!equipo) throw noEncontrado();
  return toDTO(equipo, user._id);
};

const aceptar = async (user: UserDoc, id: string) => {
  const equipo = await EquipoModel.findOneAndUpdate(
    { _id: id, estado: EstadoEquipo.PENDIENTE, "jugadores.1.userId": user._id },
    { $set: { estado: EstadoEquipo.ACTIVO }, $unset: { tokenUnion: 1 } },
    { new: true }
  );
  if (!equipo) throw noEncontrado();
  return toDTO(equipo, user._id);
};

/** El invitado rechaza, o el creador retira la invitación */
const rechazar = async (user: UserDoc, id: string) => {
  const { deletedCount } = await EquipoModel.deleteOne({
    _id: id,
    estado: EstadoEquipo.PENDIENTE,
    "jugadores.userId": user._id,
  });
  if (!deletedCount) throw noEncontrado();
  return { id };
};

/** Lo justo para que quien abre el enlace o el QR sepa a qué equipo se une */
const invitacion = async (token: string) => {
  const equipo = await EquipoModel.findOne(conCodigo(token));
  if (!equipo) throw noEncontrado();
  const creador = await UserModel.findById(equipo.jugadores[0].userId, { name: 1, imagen: 1 }).lean();
  return {
    nombre: equipo.nombre,
    color: equipo.color,
    fotoUrl: await getAvatarUrl(equipo.foto),
    creador: { nombre: creador?.name ?? equipo.jugadores[0].nombre, imagen: await getAvatarUrl(creador?.imagen) },
    /** Nombre con el que el creador apuntó a su compañero sin cuenta: quien se une ocupa esa plaza */
    plaza: equipo.estado === EstadoEquipo.ACTIVO ? (equipo.jugadores[1]?.nombre ?? null) : null,
  };
};

const unirse = async (user: UserDoc, token: string) => {
  const pendiente = await EquipoModel.findOne(conCodigo(token));
  if (!pendiente) throw noEncontrado();

  const [creador, invitado] = pendiente.jugadores;
  if (String(creador.userId) === String(user._id)) {
    throw apiError(400, "Este es tu propio equipo", "EQUIPO_CONTIGO_MISMO");
  }
  // Una plaza sin cuenta es de quien traiga el código; una invitación a una cuenta, solo de esa cuenta
  if (invitado?.userId && String(invitado.userId) !== String(user._id)) {
    throw apiError(409, "Este equipo ya ha invitado a otra persona", "EQUIPO_CON_INVITADO");
  }

  try {
    // Condicional sobre el código: si dos personas escanean a la vez, solo entra una
    const equipo = await EquipoModel.findOneAndUpdate(
      { _id: pendiente._id, estado: pendiente.estado, tokenUnion: token },
      {
        $set: {
          estado: EstadoEquipo.ACTIVO,
          jugadores: [creador, { userId: user._id, nombre: user.name! }],
          parKey: parKey(creador.userId, user._id),
        },
        $unset: { tokenUnion: 1 },
      },
      { new: true }
    );
    if (!equipo) throw noEncontrado();
    // Los torneos que el equipo jugó o juega con su plaza sin cuenta pasan a ser también suyos
    if (pendiente.estado === EstadoEquipo.ACTIVO) await TorneoService.cuentaEnEquipo(equipo._id, user);
    return toDTO(equipo, user._id);
  } catch (err) {
    if (esDuplicado(err)) throw duplicado();
    throw err;
  }
};

const editar = async (user: UserDoc, id: string, cambios: EditarEquipoBody) => {
  const equipo = await EquipoModel.findOneAndUpdate(
    { _id: id, ...mio(user._id) },
    { $set: cambios },
    { new: true }
  );
  if (!equipo) throw noEncontrado();
  return toDTO(equipo, user._id);
};

const cambiarFoto = async (user: UserDoc, id: string, file?: Express.Multer.File) => {
  if (!file?.buffer) throw apiError(400, "No se recibió ninguna imagen", "FOTO_AUSENTE");
  const equipo = await EquipoModel.findOne({ _id: id, ...mio(user._id) });
  if (!equipo) throw noEncontrado();

  const ruta = `equipos/${id}/${uuidv4()}.${EXTENSION[file.mimetype] ?? "jpg"}`;
  await bucket.file(ruta).save(file.buffer, {
    contentType: file.mimetype,
    resumable: false,
    public: false,
  }).catch(falloAlmacenamiento);

  const anterior = equipo.foto;
  equipo.foto = ruta;
  await equipo.save();
  if (anterior) {
    // La foto vieja ya no se usa: si no se puede borrar, solo queda huérfana
    await bucket
      .file(anterior)
      .delete({ ignoreNotFound: true })
      .catch((err) => console.error("Error al borrar la foto anterior del equipo:", err));
  }
  return toDTO(equipo, user._id);
};

const disolver = async (user: UserDoc, id: string) => {
  // Un equipo que nunca llegó a estar activo no deja rastro
  const borrado = await EquipoModel.deleteOne({
    _id: id,
    estado: EstadoEquipo.PENDIENTE,
    "jugadores.userId": user._id,
  });
  if (borrado.deletedCount) return { id };

  const equipo = await EquipoModel.findOneAndUpdate(
    { _id: id, estado: EstadoEquipo.ACTIVO, "jugadores.userId": user._id },
    { $set: { estado: EstadoEquipo.DISUELTO }, $unset: { parKey: 1, tokenUnion: 1 } }
  );
  if (!equipo) throw noEncontrado();
  return { id };
};

export const EquipoService = {
  invitacion,
  buscar,
  buscarJugadores,
  invitar,
  crear,
  listar,
  detalle,
  aceptar,
  rechazar,
  unirse,
  editar,
  cambiarFoto,
  disolver,
};
