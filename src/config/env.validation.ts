import { plainToInstance } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  MinLength,
  Max,
  Min,
  ValidateIf,
  validateSync,
} from 'class-validator';

/**
 * Required, not optional. Both the CORS allowlist and the refresh cookie's
 * secure/SameSite flags key off this value, so an unset NODE_ENV in a real
 * deployment silently downgrades security rather than failing loudly.
 */
export enum NodeEnv {
  Development = 'development',
  Test = 'test',
  Production = 'production',
}

export class EnvironmentVariables {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(65535)
  PORT?: number;

  @IsString()
  @IsNotEmpty()
  DB_HOST!: string;

  @IsInt()
  @Min(1)
  @Max(65535)
  DB_PORT!: number;

  @IsString()
  @IsNotEmpty()
  DB_USER!: string;

  @IsString()
  DB_PASSWORD!: string;

  @IsString()
  @IsNotEmpty()
  DB_NAME!: string;

  @IsString()
  @MinLength(32)
  JWT_SECRET!: string;

  @IsString()
  @IsNotEmpty()
  JWT_EXPIRES_IN!: string;

  @IsString()
  @MinLength(32)
  JWT_REFRESH_SECRET!: string;

  @IsString()
  @IsNotEmpty()
  JWT_REFRESH_EXPIRES_IN!: string;

  @IsString()
  @IsNotEmpty()
  CORS_ORIGIN!: string;

  @IsEnum(NodeEnv)
  NODE_ENV!: NodeEnv;

  /**
   * Absolute path to the built Angular app. Set it and the server serves the
   * frontend from the same origin; leave it out and the server is API-only,
   * which is what every dev machine and both test suites want.
   */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  CLIENT_DIST?: string;

  /**
   * Resend's API key, and the switch that decides whether mail actually leaves.
   *
   * Optional on purpose: unset, MailService logs what it would have sent and
   * returns. Every dev machine and both test suites run that way, which is
   * what keeps signup — which sends a verification mail — from depending on a
   * network and a paid account.
   */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  RESEND_API_KEY?: string;

  /**
   * The From address, and APP_URL the origin a verification link points at.
   *
   * Both are only *conditionally* optional: required the moment
   * RESEND_API_KEY is set, because mail that leaves with no From is rejected
   * by the provider and a link with no origin is unclickable. Validating them
   * together is the difference between failing at boot and discovering it from
   * the first person who cannot confirm their address.
   */
  @ValidateIf((env: EnvironmentVariables) => env.RESEND_API_KEY !== undefined)
  @IsEmail()
  MAIL_FROM?: string;

  @ValidateIf(
    (env: EnvironmentVariables) =>
      env.RESEND_API_KEY !== undefined ||
      env.GOOGLE_CLIENT_ID !== undefined ||
      env.APPLE_CLIENT_ID !== undefined,
  )
  @IsUrl({ require_tld: false, require_protocol: true })
  APP_URL?: string;

  /**
   * Google sign-in. All three or none: the routes are registered only when the
   * id and secret are both present (see GoogleAuthModule), and the callback URL
   * has to match what is registered in the Google console exactly.
   *
   * GOOGLE_CALLBACK_URL is explicit rather than derived from APP_URL, because
   * it is on the *API* and APP_URL is on the client. They are the same origin in
   * production and different ones in development, so deriving it would work in
   * exactly one environment and fail confusingly in the other. APP_URL is also
   * required once this is set — it is where the callback sends the browser.
   */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  GOOGLE_CLIENT_ID?: string;

  @ValidateIf((env: EnvironmentVariables) => env.GOOGLE_CLIENT_ID !== undefined)
  @IsString()
  @IsNotEmpty()
  GOOGLE_CLIENT_SECRET?: string;

  @ValidateIf((env: EnvironmentVariables) => env.GOOGLE_CLIENT_ID !== undefined)
  @IsUrl({ require_tld: false, require_protocol: true })
  GOOGLE_CALLBACK_URL?: string;

  /**
   * Sign in with Apple. Five keys, all required together, because four of them
   * go into signing the client secret and the fifth is where Apple POSTs back.
   *
   * There is no APPLE_CLIENT_SECRET, and that is the point: Apple's client
   * secret is a JWT signed with APPLE_PRIVATE_KEY that expires within six
   * months, so it is generated per token exchange rather than pasted here and
   * left to die on a date nobody wrote down.
   *
   * APPLE_CLIENT_ID is the **Services ID**, not the App ID — they look alike
   * and only one of them works for a web sign-in.
   */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  APPLE_CLIENT_ID?: string;

  @ValidateIf((env: EnvironmentVariables) => env.APPLE_CLIENT_ID !== undefined)
  @IsString()
  @IsNotEmpty()
  APPLE_TEAM_ID?: string;

  @ValidateIf((env: EnvironmentVariables) => env.APPLE_CLIENT_ID !== undefined)
  @IsString()
  @IsNotEmpty()
  APPLE_KEY_ID?: string;

  /** The contents of the .p8 file, newlines and all — not a path to it. */
  @ValidateIf((env: EnvironmentVariables) => env.APPLE_CLIENT_ID !== undefined)
  @IsString()
  @IsNotEmpty()
  APPLE_PRIVATE_KEY?: string;

  @ValidateIf((env: EnvironmentVariables) => env.APPLE_CLIENT_ID !== undefined)
  @IsUrl({ require_tld: false, require_protocol: true })
  APPLE_CALLBACK_URL?: string;

  /**
   * How many reverse proxies sit in front of the app — 1 behind the nginx in
   * DEPLOY.md, unset when Node is exposed directly.
   *
   * It decides what `req.ip` is, and therefore what rate limiting counts. Unset
   * behind nginx, every request looks like it came from nginx and all callers
   * share one bucket, so a handful of sign-in attempts locks out the world.
   * Set when there is no proxy, a client can forge X-Forwarded-For and have a
   * fresh bucket per request. Both failure modes are silent, which is why this
   * is explicit rather than inferred from NODE_ENV.
   */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10)
  TRUST_PROXY?: number;
}

export function validateEnv(config: Record<string, unknown>) {
  const validated = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  });

  const errors = validateSync(validated, { skipMissingProperties: false });
  if (errors.length > 0) {
    const keys = errors.map((error) => error.property).join(', ');
    throw new Error(`Invalid or missing environment variables: ${keys}`);
  }

  return validated;
}
