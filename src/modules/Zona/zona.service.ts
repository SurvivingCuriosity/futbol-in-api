import { PARTIDAS } from "@/config/partidas";
import { getCoordinatesFromString } from "@/infra/googlemaps.service";
import { FutbolinModel } from "@/modules/Futbolines/futbolin.model";
import { UserDoc, UserModel } from "@/modules/User/user.model";
import { ApiError, apiError } from "@/utils/ApiError";
import { municipios } from "futbol-in-core/constants";
import { OrigenZona } from "futbol-in-core/enum";
import { SetZonaBody } from "futbol-in-core/schemas";
import { ICoords, ZonaDTO } from "futbol-in-core/types";
import { MunicipioGeoModel } from "./municipioGeo.model";

const RADIO_TIERRA_KM = 6378.1;
const LABEL_UBICACION = "Tu ubicación";

/** ~1,1 km de precisión: suficiente para avisos, sin guardar la posición exacta */
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Municipios válidos ("Municipio, Provincia"), construido una sola vez */
let validMunicipios: Set<string> | null = null;
const isValidMunicipio = (clave: string) => {
  if (!validMunicipios) {
    validMunicipios = new Set();
    for (const region of municipios) {
      for (const province of region.provinces) {
        for (const town of province.towns) {
          validMunicipios.add(`${town.label}, ${province.label}`);
        }
      }
    }
  }
  return validMunicipios.has(clave);
};

/** Centro de un municipio; consulta a Google solo la primera vez */
const getMunicipioCenter = async (clave: string): Promise<ICoords> => {
  // Solo se geocodifican municipios de la lista: evita usar la API de pago
  // de Google como buscador abierto.
  if (!isValidMunicipio(clave)) {
    throw apiError(400, "Municipio no reconocido", "MUNICIPIO_INVALIDO");
  }

  const cached = await MunicipioGeoModel.findOne({ clave }).lean();
  if (cached) return { lat: cached.lat, lng: cached.lng };

  let coords: ICoords;
  try {
    coords = await getCoordinatesFromString(`${clave}, España`);
  } catch (err) {
    console.error(`Error geocodificando el municipio "${clave}":`, err);
    throw apiError(
      502,
      "No hemos podido localizar ese municipio. Inténtalo de nuevo.",
      "GEOCODIFICACION_FALLIDA"
    );
  }

  await MunicipioGeoModel.updateOne(
    { clave },
    { $setOnInsert: { clave, lat: coords.lat, lng: coords.lng } },
    { upsert: true }
  );
  return coords;
};

/** Centro y etiqueta que corresponden a la petición del usuario */
const resolver = async (
  input: SetZonaBody
): Promise<{ centro: ICoords; label: string }> => {
  if (input.origen === OrigenZona.UBICACION) {
    return {
      centro: { lat: input.lat, lng: input.lng },
      label: LABEL_UBICACION,
    };
  }
  return {
    centro: await getMunicipioCenter(input.municipio),
    label: input.municipio,
  };
};

/** Futbolines dentro de un círculo. No necesita el índice geoespacial. */
const countSpotsWithin = (centro: ICoords, radioKm: number) =>
  FutbolinModel.countDocuments({
    location: {
      $geoWithin: {
        $centerSphere: [[centro.lng, centro.lat], radioKm / RADIO_TIERRA_KM],
      },
    },
  });

export const zonaToDTO = (zona: UserDoc["zona"]): ZonaDTO | null => {
  if (!zona?.location?.coordinates?.length) return null;
  const [lng, lat] = zona.location.coordinates;
  return {
    centro: { lat, lng },
    radioKm: zona.radioKm,
    label: zona.label,
    origen: zona.origen as OrigenZona,
  };
};

/** Vista previa sin guardar: para pintar el círculo y el contador en el asistente */
const preview = async (input: SetZonaBody) => {
  const { centro, label } = await resolver(input);
  const centroRedondeado = {
    lat: round2(centro.lat),
    lng: round2(centro.lng),
  };
  return {
    centro: centroRedondeado,
    label,
    radioKm: input.radioKm,
    numFutbolines: await countSpotsWithin(centroRedondeado, input.radioKm),
  };
};

const setZona = async (user: UserDoc, input: SetZonaBody) => {
  // Límite de cambios diarios: cada cambio por municipio puede costar una
  // consulta a Google.
  const haceUnDia = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const previos = (user.zonaCambios ?? []) as unknown as Date[];
  const cambios = previos.filter((d) => d > haceUnDia);
  if (cambios.length >= PARTIDAS.MAX_ZONE_CHANGES_PER_DAY) {
    throw apiError(
      429,
      "Has cambiado tu zona demasiadas veces hoy. Inténtalo mañana.",
      "LIMITE_CAMBIOS_ZONA"
    );
  }

  const { centro, label } = await resolver(input);
  const lat = round2(centro.lat);
  const lng = round2(centro.lng);
  const now = new Date();

  const updated = await UserModel.findByIdAndUpdate(
    user._id,
    {
      $set: {
        zona: {
          location: { type: "Point", coordinates: [lng, lat] },
          radioKm: input.radioKm,
          radioM: input.radioKm * 1000,
          label,
          origen: input.origen,
          updatedAt: now,
        },
        zonaCambios: [...cambios, now],
      },
    },
    { new: true, runValidators: true }
  ).lean<UserDoc | null>();
  if (!updated) throw new ApiError(404, "Usuario no encontrado");

  return {
    zona: zonaToDTO(updated.zona)!,
    numFutbolines: await countSpotsWithin({ lat, lng }, input.radioKm),
  };
};

const deleteZona = async (userId: string) => {
  await UserModel.updateOne({ _id: userId }, { $unset: { zona: "" } });
};

export const ZonaService = {
  preview,
  setZona,
  deleteZona,
  countSpotsWithin,
};
