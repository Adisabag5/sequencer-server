import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { CollectionService } from './collection.service';
import { CreateCollectionDto } from './dto/create-collection.dto';
import { UpdateCollectionDto } from './dto/update-collection.dto';
import { Collection } from './entities/collection.entity';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto';
import { ApiPaginatedResponse } from '../common/decorators/api-paginated-response.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { BEARER_SCHEME } from '../config/swagger';

const NOT_YOURS = 'The row exists but belongs to someone else.';
const ID_PARAM = {
  name: 'id',
  example: '1',
  description: 'A bigint, as a string.',
};

@ApiTags('collections')
@ApiBearerAuth(BEARER_SCHEME)
@ApiUnauthorizedResponse({ description: 'Missing or expired access token.' })
@Controller('collections')
export class CollectionController {
  constructor(private readonly collectionService: CollectionService) {}

  @ApiOperation({ summary: 'Create a collection' })
  @ApiCreatedResponse({ type: Collection })
  @ApiConflictResponse({ description: 'You already have one by that name.' })
  @Post()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() createCollectionDto: CreateCollectionDto,
  ) {
    return this.collectionService.create(user.id, createCollectionDto);
  }

  @ApiOperation({
    summary: "List the caller's collections",
    description: "Only the caller's own rows, a page at a time.",
  })
  @ApiPaginatedResponse(Collection, 'A page of the caller’s collections.')
  @Get()
  findAll(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: PaginationQueryDto,
  ) {
    return this.collectionService.findAllForUser(user.id, query);
  }

  @ApiOperation({ summary: 'One collection' })
  @ApiParam(ID_PARAM)
  @ApiOkResponse({ type: Collection })
  @ApiNotFoundResponse({ description: 'No collection with that id.' })
  @ApiForbiddenResponse({ description: NOT_YOURS })
  @Get(':id')
  findOne(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.collectionService.findOneForUser(user.id, id);
  }

  @ApiOperation({ summary: 'Edit a collection' })
  @ApiParam(ID_PARAM)
  @ApiOkResponse({ type: Collection })
  @ApiNotFoundResponse({ description: 'No collection with that id.' })
  @ApiForbiddenResponse({ description: NOT_YOURS })
  @ApiConflictResponse({ description: 'You already have one by that name.' })
  @Patch(':id')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() updateCollectionDto: UpdateCollectionDto,
  ) {
    return this.collectionService.update(user.id, id, updateCollectionDto);
  }

  @ApiOperation({
    summary: 'Delete a collection',
    description:
      'Its beats are unfiled rather than destroyed — collection_id is ' +
      'SET NULL, so the saved work survives.',
  })
  @ApiParam(ID_PARAM)
  @ApiNoContentResponse({ description: 'Deleted.' })
  @ApiNotFoundResponse({ description: 'No collection with that id.' })
  @ApiForbiddenResponse({ description: NOT_YOURS })
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.collectionService.remove(user.id, id);
  }
}
