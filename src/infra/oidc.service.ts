import { OAuth2Client } from "google-auth-library";

const client = new OAuth2Client();

/**
 * Verifica un token de identidad firmado por Google (el que adjunta Cloud
 * Scheduler a sus llamadas) y devuelve la cuenta de servicio que lo emitió.
 * Lanza si la firma, la caducidad o la audiencia no son válidas.
 */
export const verifyGoogleIdToken = async (
  idToken: string,
  audience: string
): Promise<{ email: string | undefined; emailVerified: boolean }> => {
  const ticket = await client.verifyIdToken({ idToken, audience });
  const payload = ticket.getPayload();
  return {
    email: payload?.email,
    emailVerified: payload?.email_verified === true,
  };
};
