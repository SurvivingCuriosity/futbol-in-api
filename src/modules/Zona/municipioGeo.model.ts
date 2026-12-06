import { HydratedDocument, InferSchemaType, model, Schema } from "mongoose";

/**
 * Caché de la geocodificación de municipios ("Municipio, Provincia" → centro).
 * La lista de municipios del core no trae coordenadas; así cada municipio se
 * consulta a Google una sola vez.
 */
const MunicipioGeoSchema = new Schema(
  {
    clave: { type: String, required: true },
    lat: { type: Number, required: true },
    lng: { type: Number, required: true },
  },
  { timestamps: true }
);

MunicipioGeoSchema.index({ clave: 1 }, { unique: true });

export type MunicipioGeo = InferSchemaType<typeof MunicipioGeoSchema>;
export type MunicipioGeoDoc = HydratedDocument<MunicipioGeo>;
export const MunicipioGeoModel = model<MunicipioGeoDoc>(
  "MunicipioGeo",
  MunicipioGeoSchema
);
