import { PartialType } from '@nestjs/swagger';
import { CreateBeatDto } from './create-beat.dto';

export class UpdateBeatDto extends PartialType(CreateBeatDto) {}
