import { ApiProperty } from '@nestjs/swagger';
import { PageMeta } from '../pagination';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from './pagination-query.dto';

/**
 * The `meta` half of every paginated response, as a documented schema.
 *
 * `implements PageMeta` is the point: PageMeta is the interface the runtime
 * actually returns, so adding a field there without documenting it here is a
 * compile error rather than a silently stale document.
 */
export class PageMetaDto implements PageMeta {
  @ApiProperty({ description: 'Rows matching the query, across all pages.' })
  total!: number;

  @ApiProperty({ minimum: 1, description: 'The page returned (1-based).' })
  page!: number;

  @ApiProperty({
    minimum: 1,
    maximum: MAX_PAGE_SIZE,
    default: DEFAULT_PAGE_SIZE,
    description: 'Rows per page.',
  })
  limit!: number;

  @ApiProperty({ description: 'Pages available, 0 when there are no rows.' })
  totalPages!: number;

  @ApiProperty({ description: 'Whether a page after this one exists.' })
  hasNext!: boolean;

  @ApiProperty({ description: 'Whether a page before this one exists.' })
  hasPrev!: boolean;
}
