import { Storage, GetSignedUrlConfig } from "@google-cloud/storage";

// Sin credenciales explícitas: el cliente usa Application Default Credentials.
// - En Cloud Run: la identidad del servicio (futbolin-api-sa), sin claves que gestionar.
// - En local: `gcloud auth application-default login --impersonate-service-account=futbolin-api-sa@futbolinapp.iam.gserviceaccount.com`
// Las URLs firmadas se generan vía IAM signBlob, por eso la SA tiene serviceAccountTokenCreator sobre sí misma.
const storage = new Storage({ projectId: "futbolinapp" });

// Apuntamos al bucket
export const bucket = storage.bucket("futbolin");

export const getSignedReadUrl = async (filePath: string, expiresMs = 60 * 60 * 1000) => {
  const file = bucket.file(filePath);
  const [url] = await file.getSignedUrl({
    action: "read",
    expires: Date.now() + expiresMs
  } satisfies GetSignedUrlConfig);
  return url;
};
