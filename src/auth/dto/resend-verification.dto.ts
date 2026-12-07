import { ApiProperty } from '@nestjs/swagger';
import { IsEmail } from 'class-validator';

export class ResendVerificationDto {
  @ApiProperty({
    format: 'email',
    example: 'adi@example.com',
    description:
      'The address to send a fresh link to. The response is identical ' +
      'whether or not an account exists, so this route cannot be used to ' +
      'discover who has registered.',
  })
  @IsEmail()
  email!: string;
}
