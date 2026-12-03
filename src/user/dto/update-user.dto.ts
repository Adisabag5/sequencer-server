import { PartialType } from '@nestjs/swagger';
import { CreateUserDto } from './create-user.dto';

/**
 * PartialType comes from @nestjs/swagger, not @nestjs/mapped-types. It copies
 * the same validation and transformation metadata the mapped-types version does
 * and makes every field optional — and additionally carries the @ApiProperty
 * metadata across, which mapped-types knows nothing about. With the wrong
 * import this class still validates correctly but documents no fields at all,
 * which is a quiet way to publish a wrong document. The direct dependency on
 * @nestjs/mapped-types was dropped, since nothing imports it any more.
 */
export class UpdateUserDto extends PartialType(CreateUserDto) {}
