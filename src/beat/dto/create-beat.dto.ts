import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsObject, IsOptional, IsString, Length } from 'class-validator';
import { BEAT_DATA_SCHEMA } from './beat-data.dto';
import type { BeatData } from '../entities/beat.entity';

export class CreateBeatDto {
  @ApiProperty({ minLength: 1, maxLength: 100, example: 'Midnight loop' })
  @IsString()
  @Length(1, 100)
  title!: string;

  /**
   * Three distinguishable states, which is why this is nullable rather than
   * merely optional: a string files the beat, an explicit `null` unfiles it,
   * and leaving the key out entirely leaves whatever collection it is in alone
   * (BeatService.update only touches it when `!== undefined`). `@IsOptional()`
   * passes `null` through, so the type says so too.
   */
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '1',
    description:
      'A collection id files the beat there. `null` unfiles it. Omitting the ' +
      'key on PATCH leaves its current collection unchanged; on POST, ' +
      'omitting it and sending null both save the beat unfiled.',
  })
  @IsOptional()
  @IsString()
  collectionId?: string | null;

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
