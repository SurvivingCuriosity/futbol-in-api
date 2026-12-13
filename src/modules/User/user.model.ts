import {
  AuthProvider,
  OrigenZona,
  Posicion,
  UserRole,
  UserStatus,
} from "futbol-in-core/enum";
import { RADIOS_ZONA_KM } from "futbol-in-core/schemas";
import { HydratedDocument, InferSchemaType, Schema, model } from "mongoose";

const zonaSchema = new Schema(
  {
    // GeoJSON: [lng, lat]. Redondeado a ~1 km: no se guarda la posición exacta.
    location: {
      type: { type: String, enum: ["Point"], required: true },
      coordinates: { type: [Number], required: true },
    },
    radioKm: { type: Number, enum: [...RADIOS_ZONA_KM], required: true },
    /** radioKm en metros, para comparar con la distancia en la consulta de audiencia */
    radioM: { type: Number, required: true },
    label: { type: String, required: true },
    origen: { type: String, enum: Object.values(OrigenZona), required: true },
    updatedAt: { type: Date, required: true },
  },
  { _id: false }
);

const userSchema = new Schema(
  {
    name: { type: String },
    email: { type: String, required: true },
    password: { type: String },
    imagen: { type: String, default: "" },
    status: {
      type: String,
      enum: Object.values(UserStatus),
      default: UserStatus.MUST_CONFIRM_EMAIL,
    },
    role: {
      type: [String],
      enum: Object.values(UserRole),
      default: [UserRole.USER],
    },
    provider: {
      type: String,
      enum: Object.values(AuthProvider),
      required: true,
    },
    verificationCode: { type: String },
    verificationCodeExpires: { type: Date },
    // Recuperación de contraseña: código de un solo uso, guardado cifrado
    resetCode: { type: String },
    resetCodeExpires: { type: Date },
    resetCodeAttempts: { type: Number },
    /** Las sesiones emitidas antes de este momento dejan de valer */
    passwordChangedAt: { type: Date },
    nombre: { type: String, default: null },
    telefono: { type: String, default: null },
    posicion: { type: String, enum: Object.values(Posicion), default: null },
    ciudad: { type: String, default: null },

    // Zona de juego: decide qué avisos de partidas recibe. Debe quedar sin
    // definir (nunca un objeto vacío) o el índice geoespacial rechaza el documento.
    zona: { type: zonaSchema, default: undefined },
    /** Momentos de los últimos cambios de zona, para el límite diario */
    zonaCambios: { type: [Date], default: [] },
    notificaciones: {
      partidasZona: { type: Boolean, default: true },
    },
    suspendido: { type: Boolean, default: false },
    suspension: {
      motivo: { type: String },
      por: { type: Schema.Types.ObjectId, ref: "User" },
      at: { type: Date },
    },
    /** Permisos de torneos; los concede a mano la administración */
    torneos: {
      /** Puede crear torneos durante la beta cerrada */
      crear: { type: Boolean, default: false },
      /** Puede crear torneos grandes (sin límites de parejas ni mesas) */
      grandes: { type: Boolean, default: false },
    },
    partidasJugadas: { type: Number, default: 0 },
    normasPartidasAceptadasAt: { type: Date },
  },
  {
    timestamps: true,
  }
);

/** Comparación sin distinguir mayúsculas (sí distingue acentos) para nombres de usuario */
export const USERNAME_COLLATION = { locale: "es", strength: 2 } as const;

userSchema.index({ email: 1 }, { unique: true });
// Parcial: las cuentas de Google aún no tienen nombre hasta elegir username.
userSchema.index(
  { name: 1 },
  {
    unique: true,
    partialFilterExpression: { name: { $type: "string" } },
    collation: USERNAME_COLLATION,
  }
);
// Audiencia de una partida: usuarios cuya zona queda cerca del futbolín
userSchema.index({ "zona.location": "2dsphere" });

export type User = InferSchemaType<typeof userSchema>;
export type UserDoc = HydratedDocument<User>;
export const UserModel = model<UserDoc>("User", userSchema);
