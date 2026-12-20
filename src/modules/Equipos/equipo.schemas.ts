import { EQUIPOS } from "@/config/torneos";
import { z } from "zod";

const nombre = z.string().trim().min(2).max(30);
const color = z.enum(EQUIPOS.COLORES);

export const crearEquipoSchema = z
  .object({
    nombre,
    color,
    /** Nombre de usuario del compañero; sin él, se une después por QR */
    companero: z.string().trim().min(1).max(40).optional(),
    /** Nombre de un compañero que aún no tiene cuenta: el equipo juega ya, y él ocupa su plaza cuando se registre */
    companeroSinCuenta: z.string().trim().min(2).max(30).optional(),
  })
  .refine((v) => !(v.companero && v.companeroSinCuenta), { message: "Indica un compañero con cuenta o uno sin cuenta, no los dos" });
export type CrearEquipoBody = z.infer<typeof crearEquipoSchema>;

export const editarEquipoSchema = z
  .object({ nombre: nombre.optional(), color: color.optional() })
  .refine((v) => v.nombre !== undefined || v.color !== undefined, {
    message: "Indica el nombre o el color",
  });
export type EditarEquipoBody = z.infer<typeof editarEquipoSchema>;

export const unirseEquipoSchema = z.object({ token: z.string().min(10).max(64) });
export type UnirseEquipoBody = z.infer<typeof unirseEquipoSchema>;

export const invitarSchema = z.object({ companero: z.string().trim().min(1).max(40) });
export type InvitarBody = z.infer<typeof invitarSchema>;

export const buscarJugadoresQuerySchema = z.object({ q: z.string().trim().min(2).max(40) });
export type BuscarJugadoresQuery = z.infer<typeof buscarJugadoresQuerySchema>;

export const invitacionParamsSchema = z.object({ token: z.string().min(10).max(64) });
export type InvitacionParams = z.infer<typeof invitacionParamsSchema>;

export const equipoIdParamsSchema = z.object({
  id: z.string().regex(/^[0-9a-f]{24}$/i),
});
export type EquipoIdParams = z.infer<typeof equipoIdParamsSchema>;
