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
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiPayloadTooLargeResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { BeatService } from './beat.service';
import { CreateBeatDto } from './dto/create-beat.dto';
import { UpdateBeatDto } from './dto/update-beat.dto';
import { FindBeatsQueryDto } from './dto/find-beats-query.dto';
import { Beat } from './entities/beat.entity';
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
const BAD_DATA =
  '`data.version` is missing or not a positive integer, or `data` is over ' +
  'the 256 KB cap in config/payload.ts. Both are refused by the service, so ' +
  'both are a 400 — not a 413.';
const TOO_BIG =
  'The whole request body is over the JSON body limit. body-parser refuses ' +
  'it before any handler runs, which is why this one is a 413.';

@ApiTags('beats')
@ApiBearerAuth(BEARER_SCHEME)
@ApiUnauthorizedResponse({ description: 'Missing or expired access token.' })
@Controller('beats')
export class BeatController {
  constructor(private readonly beatService: BeatService) {}

  @ApiOperation({
    summary: 'Save a beat',
    description:
      '`data` is stored opaquely: Pulse owns that schema, and the server ' +
      'checks only its `version` and its size.',
  })
  @ApiCreatedResponse({ type: Beat })
  @ApiBadRequestResponse({ description: BAD_DATA })
  @ApiPayloadTooLargeResponse({ description: TOO_BIG })
  @ApiNotFoundResponse({ description: 'No collection with that collectionId.' })
  @ApiForbiddenResponse({
    description: 'That collection belongs to someone else.',
  })
  @Post()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() createBeatDto: CreateBeatDto,
  ) {
    return this.beatService.create(user.id, createBeatDto);
  }

  @ApiOperation({
    summary: "List the caller's beats",
    description:
      "Only the caller's own rows. Newest edit first, with the id as a " +
      'tiebreaker so a page cannot show the same row twice.',
  })
  @ApiPaginatedResponse(Beat, 'A page of the caller’s beats.')
  @Get()
  findAll(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: FindBeatsQueryDto,
  ) {
    return this.beatService.findAllForUser(user.id, query);
  }

  @ApiOperation({ summary: 'One beat, with its full `data`' })
  @ApiParam(ID_PARAM)
  @ApiOkResponse({ type: Beat })
  @ApiNotFoundResponse({ description: 'No beat with that id.' })
  @ApiForbiddenResponse({ description: NOT_YOURS })
  @Get(':id')
  findOne(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.beatService.findOneForUser(user.id, id);
  }

  @ApiOperation({
    summary: 'Update a beat',
    description:
      'What Pulse calls on every save after the first. Every field is ' +
      'optional; sending `data` replaces it wholesale.',
  })
  @ApiParam(ID_PARAM)
  @ApiOkResponse({ type: Beat })
  @ApiBadRequestResponse({ description: BAD_DATA })
  @ApiPayloadTooLargeResponse({ description: TOO_BIG })
  @ApiNotFoundResponse({ description: 'No beat, or no such collectionId.' })
  @ApiForbiddenResponse({ description: NOT_YOURS })
  @Patch(':id')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() updateBeatDto: UpdateBeatDto,
  ) {
    return this.beatService.update(user.id, id, updateBeatDto);
  }

  @ApiOperation({ summary: 'Delete a beat' })
  @ApiParam(ID_PARAM)
  @ApiNoContentResponse({ description: 'Deleted.' })
  @ApiNotFoundResponse({ description: 'No beat with that id.' })
  @ApiForbiddenResponse({ description: NOT_YOURS })
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.beatService.remove(user.id, id);
  }
}
