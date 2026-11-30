export type AuthUser = {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly isServiceAdmin: boolean;
  /** The refresh-token family this access token belongs to. */
  readonly sessionId: string;
};

declare module 'express-serve-static-core' {
  interface Request {
    clientIp: string;
    authUser?: AuthUser;
  }
}
