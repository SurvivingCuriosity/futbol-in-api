import { Storage, GetSignedUrlConfig } from "@google-cloud/storage";

// Sin credenciales explícitas: el cliente usa Application Default Credentials.
// - En Cloud Run: la identidad del servicio (futbolin-api-sa), sin claves que gestionar.
// - En local: `gcloud auth application-default login --impersonate-service-account=futbolin-api-sa@futbolinapp.iam.gserviceaccount.com`
// Las URLs firmadas se generan vía IAM signBlob, por eso la SA tiene serviceAccountTokenCreator sobre sí misma.
const storage = new Storage({ projectId: "futbolinapp" });

// Apuntamos al bucket
export const bucket = storage.bucket("futbolin");

const URL_TTL_MS = 60 * 60 * 1000;
const CACHE_TTL_MS = 30 * 60 * 1000;
const urlCache = new Map<string, { url: string; expira: number }>();

/**
 * URL firmada de un avatar reutilizando la última generada. Firmar cuesta una
 * llamada a Google por imagen, y un listado de partidas muestra muchos avatares.
 * Devuelve null si no hay imagen o si falla la firma.
 */
export const getAvatarUrl = async (
  filePath: string | null | undefined
): Promise<string | null> => {
  if (!filePath) return null;

  const cached = urlCache.get(filePath);
  if (cached && cached.expira > Date.now()) return cached.url;

  try {
    const url = await getSignedReadUrl(filePath, URL_TTL_MS);
    if (urlCache.size > 5000) urlCache.clear();
    urlCache.set(filePath, { url, expira: Date.now() + CACHE_TTL_MS });
    return url;
  } catch (err) {
    console.error("Error firmando URL GCS:", err);
    return null;
  }
};

export const getSignedReadUrl = async (filePath: string, expiresMs = 60 * 60 * 1000) => {
  const file = bucket.file(filePath);
  const [url] = await file.getSignedUrl({
    action: "read",
    expires: Date.now() + expiresMs
  } satisfies GetSignedUrlConfig);
  return url;
};
