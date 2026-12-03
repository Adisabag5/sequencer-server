import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, IsNotEmpty } from 'class-validator';

/**
 * Validates only "is an email" and "is non-empty" — never the password policy.
 * A 400 that says the password is too short tells an attacker the email exists,
 * which is the same account-enumeration oracle the generic 401 exists to avoid.
 */
export class SignInDto {
  @ApiProperty({ format: 'email', example: 'adi@example.com' })
  @IsEmail()
  email!: string;

  @ApiProperty({ example: 'correct-horse-battery' })
  @IsString()
  @IsNotEmpty()
  password!: string;
}
