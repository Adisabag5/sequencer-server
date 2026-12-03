import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsObject, IsOptional, IsString, Length } from 'class-validator';
import { BEAT_DATA_SCHEMA } from '../entities/beat.entity';
import type { BeatData } from '../entities/beat.entity';

export class CreateBeatDto {
  @ApiProperty({ minLength: 1, maxLength: 100, example: 'Midnight loop' })
  @IsString()
  @Length(1, 100)
  title!: string;

  @ApiPropertyOptional({
    example: '1',
    description: 'Leave it out to save the beat unfiled.',
  })
  @IsOptional()
  @IsString()
  collectionId?: string;

  /**
   * NOT validated as a nested DTO: the global `whitelist` would strip every
   * property Pulse's SavedState declares that this server does not know about,
   * which is all of them. @IsObject() plus the service's own version and size
   * checks are the whole contract.
   */
  @ApiProperty(BEAT_DATA_SCHEMA)
  @IsObject()
  data!: BeatData;
}
