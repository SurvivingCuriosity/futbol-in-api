import { z } from "zod";
import {
  FORMATOS_CATEGORIA,
  MODOS_INSCRIPCION,
  ROLES_COLABORADOR,
  TIPOS_TORNEO,
  VISIBILIDADES,
} from "./torneo.models";

const objectId = z.string().regex(/^[0-9a-f]{24}$/i);
const nombre = z.string().trim().min(3).max(60);

const formato = z.object({
  golesPorJuego: z.number().int().min(1).max(20),
  mejorDe: z.union([z.literal(1), z.literal(3), z.literal(5)]),
});

const numGrupos = z.number().int().min(1).max(64).optional();
/** Cuántas pasan de cada grupo al cuadro; "todas" deja a los grupos decidir solo el sitio en el cuadro */
const pasan = z.union([z.number().int().min(1).max(256), z.literal("todas")]).optional();

/** El grupo más pequeño tiene que poder jugar (2 parejas) y dar las que pasan */
export const maxGrupos = (parejas: number, pasan?: number | "todas") =>
  Math.floor(parejas / Math.max(2, typeof pasan === "number" ? pasan : 0));
const gruposValidos = (parejas: number, grupos: number, pasan?: number | "todas") =>
  grupos <= maxGrupos(parejas, pasan);

const categoria = z
  .object({
    nombre: z.string().trim().min(1).max(30).default("General"),
    formato: z.enum(FORMATOS_CATEGORIA),
    /** Parejas previstas cuando el número está cerrado: no entra ninguna más */
    plazas: z.number().int().min(2).max(256).optional(),
    /** Grupos y cuántas pasan se pueden dejar para el sorteo, cuando ya se sabe cuántas parejas hay */
    numGrupos,
    pasan,
    formatoGrupos: formato.optional(),
    formatoCuadro: formato,
    /** Solo si semifinales (y tercer puesto) o final se juegan distinto al resto del cuadro */
    formatoSemifinal: formato.optional(),
    formatoFinal: formato.optional(),
    tercerPuesto: z.boolean().default(false),
    /** doble = hace falta perder dos partidos para quedar fuera */
    eliminacion: z.enum(["simple", "doble"]).default("simple"),
    /** Con grupos y doble eliminación: las no clasificadas entran por el cuadro de perdedores */
    repesca: z.boolean().default(false),
  })
  .refine(
    (c) => c.formato === "eliminatoria" || c.formatoGrupos,
    { message: "Con fase de grupos hay que indicar formatoGrupos" }
  )
  .refine((c) => !c.plazas || !c.numGrupos || gruposValidos(c.plazas, c.numGrupos, c.pasan), {
    message: "Con esas parejas no se llenan tantos grupos",
  });

/**
 * Sitio que no es un bar de la app (un pabellón, un local), tal como lo devuelve el buscador
 * de direcciones. Las coordenadas son obligatorias: sitúan el torneo para enseñarlo a los de cerca.
 */
const lugar = z.object({
  nombre: z.string().trim().min(2).max(120),
  direccion: z.string().trim().max(200).optional(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  googlePlaceId: z.string().max(300).optional(),
});

const inscripcion = z.object({
  modos: z
    .array(z.enum(MODOS_INSCRIPCION))
    .min(1)
    .refine((m) => new Set(m).size === m.length, { message: "Hay formas de apuntarse repetidas" })
    // Abierto a todos o cerrado a quien organiza no se combinan con nada
    .refine((m) => m.length === 1 || !m.some((x) => x === "libre" || x === "manual"), {
      message: "«Libre» y «las apunto yo» no se combinan con otras formas",
    }),
  password: z.string().min(4).max(40).optional(),
});

export const crearTorneoSchema = z.object({
  tipo: z.enum(TIPOS_TORNEO),
  nombre,
  fecha: z.coerce.date(),
  spotId: objectId.optional(),
  lugar: lugar.optional(),
  visibilidad: z.enum(VISIBILIDADES),
  inscripcion: inscripcion.refine((i) => !i.modos.includes("contrasena") || i.password, {
    message: "Indica la contraseña del torneo",
  }),
  numMesas: z.number().int().min(1).max(100),
  categoria,
}).refine((t) => !!t.spotId !== !!t.lugar, {
  message: "Indica dónde se juega: un bar de la aplicación u otro sitio",
});
export type CrearTorneoBody = z.infer<typeof crearTorneoSchema>;

export const editarTorneoSchema = z.object({
  nombre: nombre.optional(),
  fecha: z.coerce.date().optional(),
  visibilidad: z.enum(VISIBILIDADES).optional(),
  inscripcionAbierta: z.boolean().optional(),
  pausado: z.boolean().optional(),
  /** Cambia cómo se apunta la gente; pasar a contraseña pide una */
  inscripcion: inscripcion.optional(),
  /** Contraseña nueva para apuntarse; solo en torneos con inscripción por contraseña */
  password: z.string().min(4).max(40).optional(),
  numMesas: z.number().int().min(1).max(100).optional(),
  /** Solo antes del sorteo */
  categoria: categoria.optional(),
});
export type EditarTorneoBody = z.infer<typeof editarTorneoSchema>;

/** En un torneo de una sola categoría no hace falta indicarla */
export const categoriaBodySchema = z.object({ categoriaId: objectId.optional() });

/**
 * El número de grupos se decide aquí y no al crear el torneo: hasta que se
 * cierra la inscripción no se sabe cuántas parejas hay.
 */
export const sortearSchema = categoriaBodySchema.extend({ numGrupos, pasan });
export type SortearBody = z.infer<typeof sortearSchema>;

export const apuntarseSchema = z.object({
  equipoId: objectId,
  password: z.string().max(40).optional(),
  /** El código que lleva el QR de inscripción */
  codigo: z.string().max(40).optional(),
  /** El código del enlace del torneo, cuando no es público */
  enlace: z.string().max(40).optional(),
  categoriaId: objectId.optional(),
});
export type ApuntarseBody = z.infer<typeof apuntarseSchema>;

const nombreJugador = z.string().trim().min(1).max(30);
/** Un jugador de una pareja añadida a mano: solo un nombre, o una cuenta de la aplicación */
const jugadorManual = z.union([nombreJugador, z.object({ userId: objectId })]);
export const parejaManualSchema = z.object({
  nombre: z.string().trim().min(2).max(30),
  jugadores: z.tuple([jugadorManual, jugadorManual]),
  categoriaId: objectId.optional(),
});
export type ParejaManualBody = z.infer<typeof parejaManualSchema>;

export const parejaEquipoSchema = z.object({ equipoId: objectId, categoriaId: objectId.optional() });
export type ParejaEquipoBody = z.infer<typeof parejaEquipoSchema>;

/** Las cabezas de serie de una categoría, de la 1 en adelante; las que no estén dejan de serlo */
export const cabezasSchema = z.object({
  parejaIds: z
    .array(objectId)
    .max(256)
    .refine((ids) => new Set(ids).size === ids.length, { message: "Hay parejas repetidas" }),
  categoriaId: objectId.optional(),
});
export type CabezasBody = z.infer<typeof cabezasSchema>;

export const editarParejaSchema = z.object({
  cabezaDeSerie: z.number().int().min(1).max(999).nullable().optional(),
  pagado: z.boolean().optional(),
});
export type EditarParejaBody = z.infer<typeof editarParejaSchema>;

export const resultadoSchema = z.object({
  juegos: z.array(z.object({ a: z.number().int(), b: z.number().int() })).min(1).max(5),
});
export const noPresentadoSchema = z.object({ parejaId: objectId });
export const mesaSchema = z.object({ mesa: z.number().int().min(1).nullable() });
export const colaboradorSchema = z.object({
  username: z.string().trim().min(1).max(40),
  rol: z.enum(ROLES_COLABORADOR),
});

export const torneoParamsSchema = z.object({ id: objectId });
export const parejaParamsSchema = z.object({ id: objectId, parejaId: objectId });
export const partidoParamsSchema = z.object({ id: objectId, partidoId: objectId });
export const plazaParamsSchema = z.object({
  id: objectId,
  parejaId: objectId,
  plaza: z.coerce.number().int().min(0).max(1),
});
/** Se acepta como lo teclee la gente: minúsculas, espacios o guiones */
export const codigoPlazaParamsSchema = z.object({
  id: objectId,
  codigo: z.string().max(20).transform((c) => c.toUpperCase().replace(/[^A-Z0-9]/g, "")),
});
export const cuentaPlazaSchema = z.object({ username: z.string().trim().min(1).max(40) });
export const colaboradorParamsSchema = z.object({ id: objectId, userId: objectId });
export const verQuerySchema = z.object({ t: z.string().max(64).optional() });
export const listarQuerySchema = z
  .object({
    spotId: objectId.optional(),
    /** Centro y radio (la zona de juego de quien mira): solo los torneos de dentro */
    lat: z.coerce.number().min(-90).max(90).optional(),
    lng: z.coerce.number().min(-180).max(180).optional(),
    radioKm: z.coerce.number().positive().max(500).optional(),
    /** Buscador: nombre del torneo, del sitio o ciudad */
    q: z.string().trim().min(2).max(60).optional(),
  })
  .refine((f) => [f.lat, f.lng, f.radioKm].every((v) => v === undefined) || [f.lat, f.lng, f.radioKm].every((v) => v !== undefined), {
    message: "Para buscar cerca indica lat, lng y radioKm",
  });
export type ListarQuery = z.infer<typeof listarQuerySchema>;
export const trayectoriaQuerySchema = z.object({ equipoId: objectId.optional() });
