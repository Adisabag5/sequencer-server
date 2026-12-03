import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  OneToOne,
  JoinColumn,
  Index,
} from 'typeorm';
import { ApiProperty } from '@nestjs/swagger';
import { User } from '../../user/entities/user.entity';

@Entity('profiles')
export class Profile {
  @ApiProperty({ example: '1' })
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id!: string;

  // The relation itself is not documented: it is only loaded when a service
  // asks for it, so a schema promising it would be lying on most responses.
  @OneToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  @ApiProperty({ example: '1' })
  @Index({ unique: true })
  @Column({ name: 'user_id', type: 'bigint' })
  userId!: string;

  /**
   * No `minLength` here, unlike UpdateProfileDto: the two are not the same
   * constraint. A username a *user* picks must be 3+ characters, but the one
   * allocated at signup is the sanitised email local part with no floor —
   * `a@example.com` becomes `a` — so a response schema promising 3 would be
   * false for an account that never edited its profile. The pattern and the
   * maximum do hold, since allocateUsername strips to [a-z0-9_] and slices.
   */
  @ApiProperty({
    maxLength: 30,
    pattern: '^[a-z0-9_]+$',
    example: 'adi',
    description:
      'Unique. Allocated from the email local part at signup, so it may be ' +
      'shorter than the 3-character minimum that editing it imposes.',
  })
  @Index({ unique: true })
  @Column({ length: 30 })
  username!: string;

  @ApiProperty({ minLength: 1, maxLength: 50, example: 'Adi' })
  @Column({ name: 'display_name', length: 50 })
  displayName!: string;

  @ApiProperty({ maxLength: 280, nullable: true, type: String })
  @Column({ type: 'varchar', length: 280, nullable: true })
  bio!: string | null;

  @ApiProperty({ maxLength: 500, nullable: true, type: String })
  @Column({ name: 'avatar_url', type: 'varchar', length: 500, nullable: true })
  avatarUrl!: string | null;

  @ApiProperty()
  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @ApiProperty()
  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}
