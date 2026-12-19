/**
 * API de demostración para ver torneos sin tocar ninguna base de datos real:
 * arranca en memoria, crea dos torneos de ejemplo a medio jugar e imprime sus
 * direcciones. Al cerrar el proceso, todo desaparece.
 *
 *   JWT_SECRET=demo MAPS_API_KEY=x GOOGLE_CLIENT_ID=x npx tsx src/scripts/demoTorneos.ts   (puerto 4010)
 */
import { app } from "@/index";
import { bucket } from "@/infra/gcp_storage.service";
import { ParejaTorneoModel } from "@/modules/Torneos/torneo.models";
import { TorneoService } from "@/modules/Torneos/torneo.service";
import { UserDoc, UserModel } from "@/modules/User/user.model";
import { FutbolinModel } from "@/modules/Futbolines/futbolin.model";
import { AuthProvider, DistribucionFutbolin, TipoFutbolin, TipoLugar, UserStatus } from "futbol-in-core/enum";
import { MongoMemoryServer } from "mongodb-memory-server";
import bcrypt from "bcrypt";
import mongoose from "mongoose";
import { generateVAPIDKeys } from "web-push";
import { writeFileSync } from "node:fs";
import { signToken } from "@/utils/jwt";

const PUERTO = Number(process.env.DEMO_PORT ?? 4010);
const NOMBRES = [
  "Los Zurdos", "Muñeca Rota", "Bar Manolo", "Doble Pared", "La Media Luna", "Tiki Taka",
  "Los del Fondo", "Ana y Pablo", "Pared Sur", "Los Molinillos", "Barra Fija", "Gol de Media",
  "Las Rulas", "Portería a Cero", "Los Suplentes", "Remate Seco",
];
const COLORES = ["#E5484D", "#F76B15", "#FFC53D", "#30A46C", "#12A594", "#3E63DD", "#8E4EC6", "#E93D82"];

type Torneo = Awaited<ReturnType<typeof TorneoService.crear>>;

const crear = async (orga: UserDoc, nombre: string, spotId: unknown, parejas: number, categoria: object, numGrupos?: number) => {
  const { id } = await TorneoService.crear(orga, {
    tipo: "bar",
    nombre,
    spotId: String(spotId),
    fecha: new Date(),
    visibilidad: "publico",
    inscripcion: { modos: ["manual"] },
    numMesas: 2,
    categoria: { nombre: "General", tercerPuesto: true, ...categoria },
  } as never);
  for (let i = 0; i < parejas; i++) {
    const p = await TorneoService.altaManual(orga, id, {
      nombre: NOMBRES[i],
      jugadores: [`${NOMBRES[i].split(" ").pop()} 1`, `${NOMBRES[i].split(" ").pop()} 2`],
    });
    await TorneoService.editarPareja(orga, id, p.id, { cabezaDeSerie: i + 1 });
  }
  // El color viene del equipo; las parejas añadidas a mano no tienen, se pinta aquí para la demo
  const docs = await mongoose.model("ParejaTorneo").find({ torneoId: id }).sort({ createdAt: 1 });
  await Promise.all(docs.map((d, i) => d.updateOne({ color: COLORES[i % COLORES.length] })));
  return (await TorneoService.sortear(orga, id, { numGrupos })) as Torneo;
};

/** Juega los primeros `n` partidos que estén llamados a una mesa */
const jugar = async (orga: UserDoc, torneo: Torneo, n: number, juegos: { a: number; b: number }[]) => {
  let t = torneo;
  for (let i = 0; i < n; i++) {
    const p = t.partidos.find((x) => x.estado === "llamado");
    if (!p) break;
    t = await TorneoService.enviarResultado(orga, t.id, p.id, juegos);
  }
  return t;
};

// Avisos a navegadores: la demo se da sus propias claves si no se le pasan. Cambian en cada
// arranque; la web lo nota al abrirse y rehace la suscripción.
if (!process.env.VAPID_PUBLIC_KEY) {
  const claves = generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = claves.publicKey;
  process.env.VAPID_PRIVATE_KEY = claves.privateKey;
}

/**
 * La demo no tiene credenciales de Google Cloud: las fotos se guardan en memoria y su "dirección
 * firmada" es la propia imagen (data:), que la web pinta sin tener que pedirla a ningún sitio.
 */
const fotos = new Map<string, { datos: Buffer; tipo: string }>();
bucket.file = ((ruta: string) => ({
  save: async (datos: Buffer, { contentType }: { contentType?: string } = {}) => {
    fotos.set(ruta, { datos, tipo: contentType ?? "image/jpeg" });
  },
  delete: async () => {
    fotos.delete(ruta);
  },
  getSignedUrl: async () => {
    const foto = fotos.get(ruta);
    if (!foto) throw new Error(`La demo no tiene la foto ${ruta}`);
    return [`data:${foto.tipo};base64,${foto.datos.toString("base64")}`];
  },
})) as unknown as typeof bucket.file;

(async () => {
  const mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());

  const orga = (await UserModel.create({
    email: "demo@example.com",
    name: "demo",
    nombre: "Demo",
    // Para entrar por el formulario de la web: demo@example.com / demo1234
    password: await bcrypt.hash("demo1234", 4),
    provider: Object.values(AuthProvider)[0],
    status: UserStatus.DONE,
  })) as unknown as UserDoc;

  // Otra cuenta, sin torneos, para ver inicio como alguien que no está apuntado a ninguno: demo2@example.com / demo1234
  await UserModel.create({
    email: "demo2@example.com",
    name: "demo2",
    nombre: "Lola",
    password: await bcrypt.hash("demo1234", 4),
    provider: Object.values(AuthProvider)[0],
    status: UserStatus.DONE,
  });

  // Para simular un torneo con muchas sesiones a la vez: DEMO_JUGADORES=16 crea jugador1…jugador16@example.com / demo1234
  // y deja sus sesiones en DEMO_JUGADORES_FILE (JSON: nombre de usuario → token)
  const sesion = (u: UserDoc) =>
    signToken({ id: String(u._id), email: u.email, name: u.name ?? "", role: [...u.role].map(String), status: u.status, provider: u.provider, imagen: "" });
  const sesiones: Record<string, string> = {};
  for (let i = 1; i <= Number(process.env.DEMO_JUGADORES ?? 0); i++) {
    const u = (await UserModel.create({
      email: `jugador${i}@example.com`,
      name: `jugador${i}`,
      nombre: `Jugador ${i}`,
      password: await bcrypt.hash("demo1234", 4),
      provider: Object.values(AuthProvider)[0],
      status: UserStatus.DONE,
    })) as unknown as UserDoc;
    sesiones[u.name!] = await sesion(u);
  }
  if (process.env.DEMO_JUGADORES_FILE) writeFileSync(process.env.DEMO_JUGADORES_FILE, JSON.stringify(sesiones));

  // Unos bares en el mapa, para poder vincular un torneo a uno
  const bares = [
    ["Bar Pepe", "Rúa Nova 12", "Lugo, Lugo", -7.556, 43.012],
    ["Cafetería La Esquina", "Calle Mayor 1", "Salamanca, Salamanca", -5.664, 40.965],
    ["Bar Manolo", "Avenida de Portugal 40", "Salamanca, Salamanca", -5.668, 40.958],
    ["Café Peñón", "Rúa do Príncipe 8", "Vigo, Pontevedra", -8.722, 42.237],
  ] as const;
  // Cada torneo en un bar: uno en Lugo y dos en Salamanca, para ver la lista por zona
  const [pepe, esquina, manolo] = await FutbolinModel.create(
    bares.map(([nombre, direccion, ciudad, lng, lat], i) => ({
      nombre, direccion, ciudad,
      googlePlaceId: `demo-${i}`,
      location: { type: "Point", coordinates: [lng, lat] },
      tipoLugar: Object.values(TipoLugar)[0],
      tipoFutbolin: Object.values(TipoFutbolin)[0],
      distribucion: Object.values(DistribucionFutbolin)[0],
      addedByUserId: orga._id,
    }))
  );

  // Más gente en el ranking: once cuentas con de 14 a 4 futbolines añadidos, repartidos por España
  const gente = ["lucia", "marcos", "noelia", "ivan", "carla", "sergio", "paula", "dani", "irene", "ruben", "alba"];
  const ciudades = [
    ["Madrid, Madrid", -3.703, 40.417], ["Sevilla, Sevilla", -5.984, 37.389], ["Valencia, Valencia", -0.376, 39.47],
    ["Bilbao, Bizkaia", -2.935, 43.263], ["Zaragoza, Zaragoza", -0.889, 41.649], ["Oviedo, Asturias", -5.845, 43.361],
  ] as const;
  for (const [i, name] of gente.entries()) {
    const cuenta = await UserModel.create({
      email: `${name}@example.com`,
      name,
      provider: Object.values(AuthProvider)[0],
      status: UserStatus.DONE,
    });
    await FutbolinModel.create(
      Array.from({ length: 14 - i }, (_, n) => {
        const [ciudad, lng, lat] = ciudades[(i + n) % ciudades.length];
        return {
          nombre: `Bar ${name} ${n + 1}`,
          direccion: `Calle ${n + 1}`,
          ciudad,
          googlePlaceId: `demo-${name}-${n}`,
          // Un poco separados entre sí para que no caigan en el mismo punto del mapa
          location: { type: "Point", coordinates: [lng + n * 0.004, lat + i * 0.004] },
          tipoLugar: Object.values(TipoLugar)[0],
          tipoFutbolin: Object.values(TipoFutbolin)[n % 3],
          distribucion: Object.values(DistribucionFutbolin)[0],
          addedByUserId: cuenta._id,
        };
      })
    );
  }

  const directo = await jugar(
    orga,
    await crear(orga, "Torneo del Bar Pepe", pepe._id, 8, {
      formato: "eliminatoria",
      formatoCuadro: { golesPorJuego: 7, mejorDe: 1 },
    }),
    2,
    [{ a: 7, b: 4 }]
  );
  const grupos = await jugar(
    orga,
    await crear(orga, "Liguilla de los jueves", esquina._id, 16, {
      formato: "grupos_eliminatoria",
      pasan: 2,
      formatoGrupos: { golesPorJuego: 7, mejorDe: 1 },
      formatoCuadro: { golesPorJuego: 7, mejorDe: 3 },
    }, 4),
    9,
    [{ a: 7, b: 5 }]
  );
  const grande = await jugar(
    orga,
    await crear(orga, "Abierto de 13 parejas", manolo._id, 13, {
      formato: "eliminatoria",
      formatoCuadro: { golesPorJuego: 7, mejorDe: 3 },
    }),
    3,
    [{ a: 7, b: 2 }, { a: 5, b: 7 }, { a: 7, b: 6 }]
  );

  // La cuenta de demostración juega en dos de los tres (en el otro solo organiza): así inicio enseña sus torneos en curso
  for (const t of [grupos, grande]) {
    await ParejaTorneoModel.updateOne({ torneoId: t.id, estado: "activa" }, { $set: { "jugadores.0.userId": orga._id } });
  }

  // Sesión de la cuenta de demostración, para entrar en la web sin pasar por el login
  if (process.env.DEMO_TOKEN_FILE) {
    const token = await signToken({
      id: String(orga._id), email: orga.email, name: orga.name ?? "demo", role: [...orga.role].map(String),
      status: orga.status, provider: orga.provider, imagen: "",
    });
    writeFileSync(process.env.DEMO_TOKEN_FILE, token);
  }

  app.listen(PUERTO, () => {
    console.log(`API de demostración en http://localhost:${PUERTO}`);
    for (const t of [directo, grupos, grande]) console.log(`  ${t.nombre}: /torneo/${t.id}`);
  });
})();
