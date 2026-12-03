import { Controller, Get } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { SkipThrottle } from '@nestjs/throttler';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import { HealthResponseDto } from './dto/health-response.dto';

interface Health {
  status: 'ok' | 'degraded';
  uptimeSeconds: number;
  database: 'up' | 'down';
}

/**
 * What a process manager, uptime check or load balancer polls.
 *
 * Public, because something that needs a token cannot answer "are you alive?"
 * when auth is what broke. It reports no versions, hostnames or configuration —
 * an unauthenticated endpoint should give an attacker nothing to work with.
 */
// Not rate limited: a process manager or uptime check polls this on a fixed
// interval, and throttling it would turn routine monitoring into an outage
// report. It reads nothing an attacker can use.
@ApiTags('health')
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  @Public()
  @ApiOperation({
    summary: 'Liveness, including a real database round trip',
    description:
      'Public and exempt from rate limiting, because monitoring polls it on a ' +
      'fixed interval. Always 200: a database that is down shows up as ' +
      '`status: degraded`, not as an error status.',
  })
  @ApiOkResponse({ type: HealthResponseDto })
  @Get()
  async check(): Promise<Health> {
    const databaseUp = await this.isDatabaseUp();

    return {
      status: databaseUp ? 'ok' : 'degraded',
      uptimeSeconds: Math.floor(process.uptime()),
      database: databaseUp ? 'up' : 'down',
    };
  }

  /** A real round trip: `isInitialized` stays true after the server goes away. */
  private async isDatabaseUp(): Promise<boolean> {
    try {
      await this.dataSource.query('SELECT 1');

      return true;
    } catch {
      return false;
    }
  }
}
