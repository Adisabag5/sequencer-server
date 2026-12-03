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
import { User } from '../../user/entities/user.entity';
import { Collection } from '../../collection/entities/collection.entity';

export interface BeatData {
  version: number;
  [key: string]: unknown;
}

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
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  @Column({ name: 'user_id', type: 'bigint' })
  userId!: string;

  @ManyToOne(() => Collection, (collection) => collection.beats, {
    onDelete: 'SET NULL',
    nullable: true,
  })
  @JoinColumn({ name: 'collection_id' })
  collection!: Collection | null;

  @Column({ name: 'collection_id', type: 'bigint', nullable: true })
  collectionId!: string | null;

  @Column({ length: 100 })
  title!: string;

  @Column({ type: 'json' })
  data!: BeatData;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}
