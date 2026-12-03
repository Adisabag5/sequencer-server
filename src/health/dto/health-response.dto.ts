import { ApiProperty } from '@nestjs/swagger';

/**
 * Documentation-only mirror of the Health interface in health.controller.
 *
 * Reports no versions, hostnames or configuration: the endpoint is public, and
 * an unauthenticated route should give an attacker nothing to work with.
 */
export class HealthResponseDto {
  @ApiProperty({
    enum: ['ok', 'degraded'],
    description: '`degraded` when the database round trip fails.',
  })
  status!: 'ok' | 'degraded';

  @ApiProperty({ example: 1234 })
  uptimeSeconds!: number;

  @ApiProperty({ enum: ['up', 'down'] })
  database!: 'up' | 'down';
}
