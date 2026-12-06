import type { UserDoc } from "@/modules/User/user.model";

declare global {
  namespace Express {
    interface Request {
      validated?: any;
      validatedParams?: any;
      validatedQuery?: any;
      user?: {
        id: string;
        email: string;
        name: string;
        role: string[];
        status: string;
        provider: string;
        imagen: string;
      };
      /** Usuario leído de base de datos por `requireActiveUser` */
      dbUser?: UserDoc;
    }
  }
}
