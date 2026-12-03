import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Length, MaxLength } from 'class-validator';

export class CreateCollectionDto {
  @ApiProperty({
    minLength: 1,
    maxLength: 60,
    example: 'Lo-fi',
    description: 'Unique per user — a duplicate name is a 409.',
  })
  @IsString()
  @Length(1, 60)
  name!: string;

  @ApiPropertyOptional({ maxLength: 280, example: 'Slow, dusty, 70-90 bpm.' })
  @IsOptional()
  @IsString()
  @MaxLength(280)
  description?: string;
}
