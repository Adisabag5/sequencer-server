import { ApiProperty } from '@nestjs/swagger';
import { User } from '../../user/entities/user.entity';

/**
 * Documents what signup, signin and refresh return. A documentation-only class:
 * the handlers return the AuthResponse interface from auth.service, and this
 * describes it rather than replacing it.
 *
 * The refresh token is deliberately not in here. It never appears in a body —
 * it is set as an httpOnly cookie scoped to /api/v1/auth, which is what makes it
 * unreadable to JavaScript and therefore worth revoking rather than just
 * expiring.
 */
export class AuthResponseDto {
  @ApiProperty({
    description:
      'Short-lived JWT for the Authorization header. Stateless, so it ' +
      'cannot be revoked — signout revokes the refresh token behind it.',
  })
  access_token!: string;

  @ApiProperty({ type: User })
  user!: User;
}

/** What signout answers with once the session row is revoked. */
export class MessageResponseDto {
  @ApiProperty({ example: 'Signed out' })
  message!: string;
}
