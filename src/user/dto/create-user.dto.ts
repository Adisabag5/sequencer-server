import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';

/**
 * `role` is deliberately absent, and so it is from UpdateUserDto, which derives
 * from this class. Signup is public, so a settable role would let anyone mint an
 * admin; `forbidNonWhitelisted` turns a client-sent `role` into a 400.
 *
 * The @ApiProperty options restate the class-validator rules because
 * @nestjs/swagger does not read class-validator's metadata — see the note in
 * CLAUDE.md on why this project writes them out rather than using the CLI
 * plugin.
 */
export class CreateUserDto {
  @ApiProperty({
    format: 'email',
    maxLength: 100,
    example: 'adi@example.com',
  })
  @IsEmail()
  @MaxLength(100)
  email!: string;

  @ApiProperty({
    minLength: 8,
    example: 'correct-horse-battery',
    description: 'At least 8 characters. Hashed with bcrypt, never stored raw.',
  })
  @IsString()
  @MinLength(8)
  password!: string;
}
