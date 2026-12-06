import { app } from "@/index";
import { sendVerifyEmail } from "@/infra/mailservice";
import request from "supertest";
import { vi } from "vitest";

export const api = () => request(app);

/** Último código de verificación "enviado" por email */
export const ultimoCodigo = (): string => {
  const calls = vi.mocked(sendVerifyEmail).mock.calls;
  if (calls.length === 0) throw new Error("No se ha enviado ningún código");
  return calls[calls.length - 1][1];
};

type NuevoUsuario = { email?: string; username?: string; password?: string };

/** Registra un usuario por la API y verifica su email. Devuelve su token y datos. */
export const crearUsuarioVerificado = async ({
  email = "fer@example.com",
  username = "fer",
  password = "secreta123",
}: NuevoUsuario = {}) => {
  const registro = await api()
    .post("/auth/register")
    .send({ email, username, password });
  if (registro.status !== 200) {
    throw new Error(`Registro falló: ${registro.status} ${registro.text}`);
  }

  const verificacion = await api()
    .post("/auth/verify-email")
    .send({ email, code: ultimoCodigo() });
  if (verificacion.status !== 200) {
    throw new Error(`Verificación falló: ${verificacion.status} ${verificacion.text}`);
  }

  const { token, user } = verificacion.body.data;
  return { token: token as string, user, email, username, password };
};

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
