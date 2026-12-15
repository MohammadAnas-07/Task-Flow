// Fields the auth and role middleware attach to the request (type-check only).
import type { JwtPayload } from 'jsonwebtoken';

declare global {
  namespace Express {
    interface Request {
      user?: JwtPayload;
      projectRole?: { isOwner: boolean; role: string };
    }
  }
}

export {};
