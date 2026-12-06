import { getCoordinatesFromString } from "@/infra/googlemaps.service";
import { FutbolinModel } from "@/modules/Futbolines/futbolin.model";
import { UserModel } from "@/modules/User/user.model";
import {
  DistribucionFutbolin,
  OrigenZona,
  TipoFutbolin,
  TipoLugar,
  UserStatus,
} from "futbol-in-core/enum";
import { Types } from "mongoose";
import { describe, expect, it, vi } from "vitest";
import { api, bearer, createVerifiedUser } from "./helpers";

// El geocodificador de Google se sustituye: ningún test sale a internet.
vi.mock("@/infra/googlemaps.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/infra/googlemaps.service")>()),
  getCoordinatesFromString: vi.fn(async () => ({ lat: 40.9701, lng: -5.6635 })),
}));

const SALAMANCA = { lat: 40.9701, lng: -5.6635 };

const createSpot = (nombre: string, lat: number, lng: number) =>
  FutbolinModel.create({
    nombre,
    direccion: "Calle Mayor 1",
    googlePlaceId: `place-${nombre}`,
    ciudad: "Salamanca, Salamanca",
    location: { type: "Point", coordinates: [lng, lat] },
    tipoLugar: Object.values(TipoLugar)[0],
    tipoFutbolin: Object.values(TipoFutbolin)[0],
    distribucion: Object.values(DistribucionFutbolin)[0],
    addedByUserId: new Types.ObjectId(),
  });

const locationZona = (radioKm = 15) => ({
  origen: OrigenZona.UBICACION,
  ...SALAMANCA,
  radioKm,
});

describe("PUT /user/zona", () => {
  it("guarda la zona por ubicación, redondeada, y cuenta los futbolines dentro", async () => {
    const { token } = await createVerifiedUser();
    await createSpot("centro", 40.965, -5.664); // ~0,6 km
    await createSpot("alba", 40.8246, -5.5153); // ~20 km
    await createSpot("madrid", 40.4168, -3.7038); // ~176 km

    const res = await api().put("/user/zona").set(bearer(token)).send(locationZona(15));

    expect(res.status).toBe(200);
    expect(res.body.data.numFutbolines).toBe(1);
    expect(res.body.data.zona).toEqual({
      centro: { lat: 40.97, lng: -5.66 },
      radioKm: 15,
      label: "Tu ubicación",
      origen: OrigenZona.UBICACION,
    });

    const enDb = await UserModel.findOne({ email: "fer@example.com" }).lean();
    expect(enDb?.zona?.location?.coordinates).toEqual([-5.66, 40.97]);
    expect(enDb?.zona?.radioM).toBe(15000);
  });

  it("un radio mayor incluye más futbolines", async () => {
    const { token } = await createVerifiedUser();
    await createSpot("centro", 40.965, -5.664);
    await createSpot("alba", 40.8246, -5.5153);

    const res = await api().put("/user/zona").set(bearer(token)).send(locationZona(30));

    expect(res.body.data.numFutbolines).toBe(2);
  });

  it("por municipio geocodifica una sola vez y reutiliza el resultado", async () => {
    const { token } = await createVerifiedUser();
    const body = {
      origen: OrigenZona.MUNICIPIO,
      municipio: "Salamanca, Salamanca",
      radioKm: 15,
    };

    const primera = await api().put("/user/zona").set(bearer(token)).send(body);
    const segunda = await api().put("/user/zona").set(bearer(token)).send(body);

    expect(primera.status).toBe(200);
    expect(primera.body.data.zona.label).toBe("Salamanca, Salamanca");
    expect(primera.body.data.zona.origen).toBe(OrigenZona.MUNICIPIO);
    expect(segunda.status).toBe(200);
    expect(vi.mocked(getCoordinatesFromString)).toHaveBeenCalledTimes(1);
  });

  it("rechaza un municipio que no está en la lista, sin consultar a Google", async () => {
    const { token } = await createVerifiedUser();

    const res = await api().put("/user/zona").set(bearer(token)).send({
      origen: OrigenZona.MUNICIPIO,
      municipio: "Springfield, Oregón",
      radioKm: 15,
    });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("MUNICIPIO_INVALIDO");
    expect(vi.mocked(getCoordinatesFromString)).not.toHaveBeenCalled();
  });

  it("rechaza un radio que no es de los permitidos", async () => {
    const { token } = await createVerifiedUser();
    const res = await api().put("/user/zona").set(bearer(token)).send(locationZona(20));
    expect(res.status).toBe(400);
  });

  it("no permite configurar zona a una cuenta sin email verificado", async () => {
    const registro = await api()
      .post("/auth/register")
      .send({ email: "pendiente@example.com", username: "pendiente", password: "secreta123" });

    const res = await api()
      .put("/user/zona")
      .set(bearer(registro.body.data.token))
      .send(locationZona());

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("CUENTA_INCOMPLETA");
  });

  it("no permite configurar zona a una cuenta suspendida aunque su token siga vigente", async () => {
    const { token } = await createVerifiedUser();
    await UserModel.updateOne({ email: "fer@example.com" }, { suspendido: true });

    const res = await api().put("/user/zona").set(bearer(token)).send(locationZona());

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("CUENTA_SUSPENDIDA");
  });
});

describe("zona en GET /user/me", () => {
  it("sin zona devuelve null y los avisos activados por defecto", async () => {
    const { token } = await createVerifiedUser();

    const res = await api().get("/user/me").set(bearer(token));

    expect(res.body.data.zona).toBeNull();
    expect(res.body.data.notificaciones).toEqual({ partidasZona: true });
    expect(res.body.data.partidasJugadas).toBe(0);
    expect(res.body.data.normasPartidasAceptadas).toBe(false);
  });

  it("refleja la zona guardada y desaparece al borrarla", async () => {
    const { token } = await createVerifiedUser();
    await api().put("/user/zona").set(bearer(token)).send(locationZona(30));

    const conZona = await api().get("/user/me").set(bearer(token));
    expect(conZona.body.data.zona.radioKm).toBe(30);

    const borrado = await api().delete("/user/zona").set(bearer(token));
    expect(borrado.status).toBe(200);

    const sinZona = await api().get("/user/me").set(bearer(token));
    expect(sinZona.body.data.zona).toBeNull();
  });
});

describe("GET /zona/preview", () => {
  it("devuelve centro y número de futbolines sin guardar nada", async () => {
    const { token } = await createVerifiedUser();
    await createSpot("centro", 40.965, -5.664);

    const res = await api()
      .get("/zona/preview")
      .query({ origen: OrigenZona.UBICACION, lat: "40.9701", lng: "-5.6635", radioKm: "5" })
      .set(bearer(token));

    expect(res.status).toBe(200);
    expect(res.body.data.numFutbolines).toBe(1);
    const enDb = await UserModel.findOne({ email: "fer@example.com" }).lean();
    expect(enDb?.zona).toBeUndefined();
  });
});

describe("preferencias y normas", () => {
  it("permite desactivar los avisos de zona", async () => {
    const { token } = await createVerifiedUser();

    const res = await api()
      .patch("/user/notificaciones")
      .set(bearer(token))
      .send({ partidasZona: false });
    expect(res.status).toBe(200);

    const me = await api().get("/user/me").set(bearer(token));
    expect(me.body.data.notificaciones.partidasZona).toBe(false);
  });

  it("registra la aceptación de las normas una sola vez", async () => {
    const { token } = await createVerifiedUser();

    await api().post("/user/normas-partidas").set(bearer(token));
    const primera = await UserModel.findOne({ email: "fer@example.com" }).lean();
    await api().post("/user/normas-partidas").set(bearer(token));
    const segunda = await UserModel.findOne({ email: "fer@example.com" }).lean();

    expect(primera?.normasPartidasAceptadasAt).toBeInstanceOf(Date);
    expect(segunda?.normasPartidasAceptadasAt).toEqual(primera?.normasPartidasAceptadasAt);
    const me = await api().get("/user/me").set(bearer(token));
    expect(me.body.data.normasPartidasAceptadas).toBe(true);
  });
});

describe("inicio de sesión de cuentas suspendidas", () => {
  it("rechaza el login", async () => {
    const { email, password } = await createVerifiedUser();
    await UserModel.updateOne({ email }, { suspendido: true, status: UserStatus.DONE });

    const res = await api().post("/auth/login").send({ email, password });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("CUENTA_SUSPENDIDA");
  });
});
