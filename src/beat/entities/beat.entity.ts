import {
  Entity,
  Column,
  Index,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import { ApiProperty, ApiPropertyOptions } from '@nestjs/swagger';
import { User } from '../../user/entities/user.entity';
import { Collection } from '../../collection/entities/collection.entity';

export interface BeatData {
  version: number;
  [key: string]: unknown;
}

/**
 * Documented as a free-form object, which is what it is: `data` holds Pulse's
 * SavedState verbatim and the frontend owns that schema. The server validates
 * only that `version` is a positive integer and that the payload fits under the
 * size cap — writing the rest out here would be a second, stale copy of a
 * schema this server deliberately does not own.
 */
export const BEAT_DATA_SCHEMA: ApiPropertyOptions = {
  type: 'object',
  additionalProperties: true,
  description:
    "Pulse's SavedState, stored opaquely — {version, bpm, activeKit, tracks[]}." +
    ' The only rules the server enforces are a positive integer `version` and' +
    ' a payload under the size cap in config/payload.ts.',
  example: { version: 2, bpm: 90, activeKit: 'acoustic', tracks: [] },
};

// The beats library query is `WHERE user_id = ? ORDER BY updated_at DESC, id
// DESC` (see BeatService.findAllForUser). Column order here is what makes that
// one index scan instead of a sort: user_id first narrows to the caller's rows,
// then updated_at and id leave those rows already in the order asked for, so
// InnoDB reads the index backwards and MySQL never builds a temporary result to
// sort. The `?collectionId=` variant keeps the same prefix and filters
// collection_id as it walks, so it stays sorted too.
//
// Declared on the entity and not only in the migration, because development
// runs with `synchronize: true`: an index that existed only in SQL would be
// dropped the next time the dev app booted, and the next `migration:generate`
// would emit a DROP for it.
@Index('IDX_beats_user_id_updated_at_id', ['userId', 'updatedAt', 'id'])
@Entity('beats')
export class Beat {
  @ApiProperty({ example: '1' })
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id!: string;

  // Relations are left undocumented on purpose: they are loaded only when a
  // service asks for them, so a schema promising them would be lying.
  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  @ApiProperty({ example: '1', description: 'The owner. Always the caller.' })
  @Column({ name: 'user_id', type: 'bigint' })
  userId!: string;

  @ManyToOne(() => Collection, (collection) => collection.beats, {
    onDelete: 'SET NULL',
    nullable: true,
  })
  @JoinColumn({ name: 'collection_id' })
  collection!: Collection | null;

  @ApiProperty({
    example: '1',
    nullable: true,
    type: String,
    description: 'null while the beat is unfiled.',
  })
  @Column({ name: 'collection_id', type: 'bigint', nullable: true })
  collectionId!: string | null;

  @ApiProperty({ minLength: 1, maxLength: 100, example: 'Midnight loop' })
  @Column({ length: 100 })
  title!: string;

  @ApiProperty(BEAT_DATA_SCHEMA)
  @Column({ type: 'json' })
  data!: BeatData;

  @ApiProperty()
  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @ApiProperty()
  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}
