import { Body, Controller, Get, Param, Patch } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ProfileService } from './profile.service';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { Profile } from './entities/profile.entity';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { BEARER_SCHEME } from '../config/swagger';

/**
 * Settled: profiles are never public. Every route here requires a token,
 * including the lookup by username.
 */
@ApiTags('profiles')
@ApiBearerAuth(BEARER_SCHEME)
@ApiUnauthorizedResponse({ description: 'Missing or expired access token.' })
@Controller('profiles')
export class ProfileController {
  constructor(private readonly profileService: ProfileService) {}

  @ApiOperation({ summary: "The caller's own profile" })
  @ApiOkResponse({ type: Profile })
  @Get('me')
  findMine(@CurrentUser() user: AuthenticatedUser) {
    return this.profileService.findByUserId(user.id);
  }

  @ApiOperation({
    summary: "Edit the caller's own profile",
    description:
      'The id comes from the token, never from the URL. Every field is ' +
      'optional; send only what changes.',
  })
  @ApiOkResponse({ type: Profile })
  @ApiConflictResponse({ description: 'That username is taken.' })
  @Patch('me')
  updateMine(
    @CurrentUser() user: AuthenticatedUser,
    @Body() updateProfileDto: UpdateProfileDto,
  ) {
    return this.profileService.update(user.id, updateProfileDto);
  }

  @ApiOperation({
    summary: 'Look up a profile by username',
    description: 'Requires a token like everything else here.',
  })
  @ApiParam({ name: 'username', example: 'adi' })
  @ApiOkResponse({ type: Profile })
  @ApiNotFoundResponse({ description: 'No profile with that username.' })
  @Get(':username')
  findOne(@Param('username') username: string) {
    return this.profileService.findByUsername(username);
  }
}
