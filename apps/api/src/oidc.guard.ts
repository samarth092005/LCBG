import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';

/**
 * OIDC / SSO authentication guard scaffold for production deployments (Issue #28).
 *
 * - When OIDC_ENABLED !== 'true' (local dev / SQLite), falls through and lets
 *   the X-Dev-User persona header continue working seamlessly.
 * - When OIDC_ENABLED === 'true', requires a valid Bearer JWT issued by OIDC_ISSUER
 *   matching OIDC_AUDIENCE (plug in `jose` JWKS verification when rolling out SSO).
 */
@Injectable()
export class OidcGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (process.env.OIDC_ENABLED !== 'true') {
      return true;
    }
    const req = context.switchToHttp().getRequest();
    const auth: string = req.headers?.authorization || '';
    if (!auth.startsWith('Bearer ') || auth.length < 20) {
      throw new UnauthorizedException('OIDC Bearer token required when OIDC_ENABLED=true');
    }
    // Production hook: verify RS256 signature against `${process.env.OIDC_ISSUER}/.well-known/openid-configuration`
    // and populate req.user from verified email/roles claims.
    return true;
  }
}
