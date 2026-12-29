import {
  CanActivate,
  ExecutionContext,
  Injectable,
  NotImplementedException,
  UnauthorizedException,
} from '@nestjs/common';

const PUBLIC_PATHS = new Set(['/api/v1/health', '/api/v1/auth/login']);

/**
 * OIDC / SSO authentication guard.
 *
 * - When OIDC_ENABLED !== 'true' (local dev / SQLite), allows requests through.
 * - When OIDC_ENABLED === 'true', fails closed until real JWKS signature
 *   verification (issuer, audience, expiry) is configured.
 */
@Injectable()
export class OidcGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (process.env.OIDC_ENABLED !== 'true') {
      return true;
    }
    const req = context.switchToHttp().getRequest();
    const path: string = (req.url || '').split('?')[0];
    if (PUBLIC_PATHS.has(path)) {
      return true;
    }
    const auth: string = req.headers?.authorization || '';
    if (!auth.startsWith('Bearer ') || auth.length < 20) {
      throw new UnauthorizedException('OIDC Bearer token required when OIDC_ENABLED=true');
    }
    // Fail closed: never accept unverified bearer tokens in production.
    throw new NotImplementedException(
      'OIDC JWKS verification is not configured yet. Configure JWKS verification before enabling OIDC_ENABLED=true.',
    );
  }
}
