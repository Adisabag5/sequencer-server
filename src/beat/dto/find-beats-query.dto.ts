import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';

export class FindBeatsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    example: '1',
    description: 'Narrow the page to one collection.',
  })
  @IsOptional()
  @IsString()
  collectionId?: string;
}
