import { Type, applyDecorators } from '@nestjs/common';
import { ApiExtraModels, ApiOkResponse, getSchemaPath } from '@nestjs/swagger';
import { PageMetaDto } from '../dto/page-meta.dto';

/**
 * Documents a list endpoint's `{ items, meta }` wrapper.
 *
 * A generic can't be reflected — `Paginated<Beat>` is erased by the time the
 * decorator runs, and @ApiOkResponse({ type: [Beat] }) would advertise a bare
 * array, which is the one shape these endpoints never return. So the wrapper is
 * written out as a schema, with the item type referenced by $ref.
 *
 * @ApiExtraModels is what puts the referenced classes into components/schemas:
 * they appear in no handler signature, so nothing else would pull them in and
 * the $ref would dangle.
 */
export const ApiPaginatedResponse = <TModel extends Type<unknown>>(
  model: TModel,
  description?: string,
) =>
  applyDecorators(
    ApiExtraModels(PageMetaDto, model),
    ApiOkResponse({
      description: description ?? `A page of ${model.name} rows.`,
      schema: {
        type: 'object',
        required: ['items', 'meta'],
        properties: {
          items: { type: 'array', items: { $ref: getSchemaPath(model) } },
          meta: { $ref: getSchemaPath(PageMetaDto) },
        },
      },
    }),
  );
