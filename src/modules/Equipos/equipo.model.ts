import { EQUIPOS } from "@/config/torneos";
import { HydratedDocument, InferSchemaType, model, Schema } from "mongoose";

export enum EstadoEquipo {
  /** Falta que el compañero acepte o se una por QR: aún no puede inscribirse en torneos */
  PENDIENTE = "pendiente",
  ACTIVO = "activo",
  /** Ya no se usa, pero se conserva porque puede aparecer en torneos jugados */
  DISUELTO = "disuelto",
}

const JugadorSchema = new Schema(
  {
    /** Sin valor = jugador sin cuenta, añadido a mano por un organizador */
    userId: { type: Schema.Types.ObjectId, ref: "User" },
    /** Nombre en el momento de entrar; se muestra si la cuenta ya no existe */
    nombre: { type: String, required: true },
  },
  { _id: false }
);

const EquipoSchema = new Schema(
  {
    nombre: { type: String, required: true },
    color: { type: String, enum: EQUIPOS.COLORES, required: true },
    /** Ruta de la foto en el almacenamiento */
    foto: { type: String, default: null },
    /** El creador es siempre el primero; el segundo puede faltar mientras está pendiente */
    jugadores: { type: [JugadorSchema], required: true },
    estado: {
      type: String,
      enum: Object.values(EstadoEquipo),
      default: EstadoEquipo.PENDIENTE,
    },
    /**
     * Los dos jugadores, ordenados. Solo existe mientras el equipo está
     * pendiente o activo: así el índice único impide dos equipos con la misma
     * pareja aunque se creen a la vez.
     */
    parKey: { type: String },
    /** Código del QR para unirse; existe mientras está pendiente o mientras el compañero no tiene cuenta */
    tokenUnion: { type: String },
  },
  { timestamps: true }
);

const soloTexto = (campo: string) => ({
  unique: true,
  partialFilterExpression: { [campo]: { $type: "string" } },
});
EquipoSchema.index({ parKey: 1 }, soloTexto("parKey"));
EquipoSchema.index({ tokenUnion: 1 }, soloTexto("tokenUnion"));
EquipoSchema.index({ "jugadores.userId": 1, estado: 1 });

export type Equipo = InferSchemaType<typeof EquipoSchema>;
export type EquipoDoc = HydratedDocument<Equipo>;
export const EquipoModel = model<EquipoDoc>("Equipo", EquipoSchema);
