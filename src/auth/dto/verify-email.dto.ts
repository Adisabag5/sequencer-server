import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

export class VerifyEmailDto {
  @ApiProperty({
    description:
      'The token from the verification link. Validated only as "a non-empty ' +
      'string" — an unknown, expired and already-used token all answer the ' +
      'same 400, so a stricter shape here would only move the tell earlier.',
    example: 'Yx9k2mQ1pLw8vZ3tR7nJ0hC5bF4dS6aG2eK8uT1oI9M',
  })
  @IsString()
  @IsNotEmpty()
  token!: string;
}
