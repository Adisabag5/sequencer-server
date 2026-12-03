import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsOptional,
  IsString,
  IsUrl,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';

export class UpdateProfileDto {
  @ApiPropertyOptional({
    minLength: 3,
    maxLength: 30,
    pattern: '^[a-z0-9_]+$',
    example: 'adi',
    description: 'Unique across all users — a taken username is a 409.',
  })
  @IsOptional()
  @IsString()
  @Length(3, 30)
  @Matches(/^[a-z0-9_]+$/, {
    message:
      'username may contain only lowercase letters, numbers and underscores',
  })
  username?: string;

  @ApiPropertyOptional({ minLength: 1, maxLength: 50, example: 'Adi' })
  @IsOptional()
  @IsString()
  @Length(1, 50)
  displayName?: string;

  @ApiPropertyOptional({ maxLength: 280, example: 'Makes beats on the train.' })
  @IsOptional()
  @IsString()
  @MaxLength(280)
  bio?: string;

  @ApiPropertyOptional({
    maxLength: 500,
    format: 'url',
    example: 'https://example.com/avatar.png',
    description: 'An absolute URL — the protocol is required.',
  })
  @IsOptional()
  @IsUrl({ require_protocol: true })
  @MaxLength(500)
  avatarUrl?: string;
}
