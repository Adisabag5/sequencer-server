import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { UserService } from './user.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { User } from './entities/user.entity';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto';
import { ApiPaginatedResponse } from '../common/decorators/api-paginated-response.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/roles.enum';
import { RolesGuard } from '../auth/guards/roles.guard';
import { BEARER_SCHEME } from '../config/swagger';

/**
 * Administrative CRUD over accounts. Pulse itself never calls these — it signs
 * people in through /auth and reads their details through /profiles — so the
 * whole controller is ADMIN-only.
 *
 * Before this, every route except DELETE was open to any signed-in user:
 * `GET /user` listed every account's email, and `PATCH /user/:id` took the id
 * straight from the URL without comparing it to the caller. Since update()
 * re-hashes `password`, that was account takeover, not just tampering.
 *
 * Self-service (change my own email or password) is deliberately NOT restored
 * here. It belongs on a `/user/me`-shaped route that derives the id from the
 * token, the way /profiles/me already does — never from a path parameter.
 */
@ApiTags('user')
@ApiBearerAuth(BEARER_SCHEME)
@ApiUnauthorizedResponse({ description: 'Missing or expired access token.' })
@ApiForbiddenResponse({ description: 'The caller is not an ADMIN.' })
@Roles(Role.ADMIN)
@UseGuards(RolesGuard)
@Controller('user')
export class UserController {
  constructor(private readonly userService: UserService) {}

  @ApiOperation({
    summary: 'Create an account as an admin',
    description:
      'Takes no `role`: the column default makes every new account a USER, ' +
      'and promoting is out of band via `pnpm set-role`. A client-sent ' +
      '`role` is a 400 from the global pipe, not a silent ignore.',
  })
  @ApiCreatedResponse({ type: User })
  @ApiConflictResponse({ description: 'That email already has an account.' })
  @Post()
  create(@Body() createUserDto: CreateUserDto) {
    return this.userService.create(createUserDto);
  }

  @ApiOperation({ summary: 'List every account' })
  @ApiPaginatedResponse(User, 'A page of accounts.')
  @Get()
  findAll(@Query() query: PaginationQueryDto) {
    return this.userService.findAll(query);
  }

  @ApiOperation({ summary: 'One account' })
  @ApiParam({ name: 'id', example: '1', description: 'A bigint, as a string.' })
  @ApiOkResponse({ type: User })
  @ApiNotFoundResponse({ description: 'No user with that id.' })
  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.userService.findOne(id);
  }

  @ApiOperation({
    summary: 'Edit an account',
    description: 'Sending `password` re-hashes it with bcrypt.',
  })
  @ApiParam({ name: 'id', example: '1', description: 'A bigint, as a string.' })
  @ApiOkResponse({ type: User })
  @ApiNotFoundResponse({ description: 'No user with that id.' })
  @ApiConflictResponse({
    description: 'That email belongs to another account.',
  })
  @Patch(':id')
  update(@Param('id') id: string, @Body() updateUserDto: UpdateUserDto) {
    return this.userService.update(id, updateUserDto);
  }

  @ApiOperation({
    summary: 'Delete an account',
    description:
      'Cascades: the profile, collections and beats go with it, and so do ' +
      'that user’s refresh-token rows.',
  })
  @ApiParam({ name: 'id', example: '1', description: 'A bigint, as a string.' })
  @ApiOkResponse({ description: 'Deleted.' })
  @ApiNotFoundResponse({ description: 'No user with that id.' })
  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.userService.remove(id);
  }
}
