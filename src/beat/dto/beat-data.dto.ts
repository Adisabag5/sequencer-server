import { ApiProperty, ApiPropertyOptions } from '@nestjs/swagger';

/**
 * The part of a beat's `data` the server actually has an opinion about.
 *
 * **Documentation only — never use this as a nested validation target.** `data`
 * holds Pulse's SavedState verbatim and the frontend owns that schema; adding
 * `@ValidateNested()`/`@Type(() => BeatDataDto)` to the property that uses this
 * would let the global `whitelist` strip every key declared here, which is all
 * of them but `version`. `@IsObject()` plus BeatService.assertValidData is the
 * whole contract.
 *
 * No `additionalProperties: false`, deliberately: everything else Pulse sends
 * is passed through and stored, and in JSON Schema an absent
 * `additionalProperties` already permits exactly that.
 */
export class BeatDataDto {
  @ApiProperty({
    type: 'integer',
    minimum: 1,
    example: 2,
    description:
      "Pulse's SavedState version. Required, and a positive integer — " +
      'BeatService rejects a missing, fractional or non-positive value with ' +
      'a 400 before anything is saved.',
  })
  version!: number;
}

/**
 * Applied to `data` on both the Beat entity and CreateBeatDto, so the two
 * cannot drift. A `$ref` to the class rather than an inline object schema,
 * because `@ApiProperty`'s `required` is a boolean — "is this property
 * required" — and so cannot carry a nested JSON Schema `required: ['version']`.
 */
export const BEAT_DATA_SCHEMA: ApiPropertyOptions = {
  type: BeatDataDto,
  description:
    "Pulse's SavedState, stored opaquely — {version, bpm, activeKit, " +
    'tracks[]}. Only `version` and the 256 KB size cap in config/payload.ts ' +
    'are enforced; every other key is passed through untouched.',
};
