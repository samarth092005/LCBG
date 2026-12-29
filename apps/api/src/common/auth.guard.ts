import { CanActivate, ExecutionContext, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthService } from '../auth.service';

export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/**
 * Global Bearer token guard (enforces login on every route except @Public()).
 * Zero X-Dev-User bypass and zero CFO fallback.
 */
@Injectable()
export class BearerAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest();
    const authHeader: string | undefined = req.headers?.authorization || req.headers?.Authorization;
    const verified = this.auth.verifyToken(authHeader);
    if (!verified) {
      throw new UnauthorizedException('Authentication required. Provide a valid Authorization: Bearer <token> header.');
    }
    req.user = verified;
    // Keep downstream controllers reading the verified email only (never untrusted client headers).
    req.headers['x-dev-user'] = verified.email;
    return true;
  }
}
