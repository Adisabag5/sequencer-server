import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
  Unique,
} from 'typeorm';
import { Exclude } from 'class-transformer';
import { ApiHideProperty } from '@nestjs/swagger';
import { User } from '../../user/entities/user.entity';
import { AuthProvider } from '../enums/auth-provider.enum';

/**
 * One way a user can sign in. A user has one row per provider.
 *
 * This exists so password login stops being the only shape an account can have.
 * `users.password_hash` was `NOT NULL`, so a Google-only user — who has no
 * password — could not be represented at all. Moving the hash here makes
 * "password" a provider like any other, and the next two tasks add rows rather
 * than columns.
 *
 * Nothing user-visible changes with this table. It is the shape, not a feature.
 */
@Entity('auth_identities')
// One identity per provider per user: you cannot have two passwords.
@Unique('UQ_auth_identities_user_id_provider', ['userId', 'provider'])
// And one account per external identity, so two users cannot claim the same
// Google account. Harmless for password rows even though they all share a NULL
// provider_user_id: MySQL treats NULLs in a unique index as distinct from each
// other, so every password row is unique by definition.
@Unique('UQ_auth_identities_provider_provider_user_id', [
  'provider',
  'providerUserId',
])
export class AuthIdentity {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  @Index()
  @Column({ name: 'user_id', type: 'bigint' })
  userId!: string;

  @Column({ type: 'enum', enum: AuthProvider })
  provider!: AuthProvider;

  /**
   * The provider's own id for this person — Google's `sub`, Apple's `sub`.
   *
   * Null for `PASSWORD`, where the account is identified by `users.email` and
   * there is no external id to record. Matched on rather than the email,
   * because an external account's email can change and its subject cannot.
   */
  @Column({
    name: 'provider_user_id',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  providerUserId!: string | null;

  /**
   * bcrypt hash, for `PASSWORD` only; null for every external provider.
   *
   * The two decorators moved here with the hash and are both still needed:
   * @Exclude() is class-transformer and keeps it out of responses,
   * @ApiHideProperty() is @nestjs/swagger and keeps it out of the published
   * schema. Different libraries, different metadata, neither implies the other
   * — and the comment that said so lived on the old column.
   */
  @ApiHideProperty()
  @Exclude()
  @Column({
    name: 'password_hash',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  passwordHash!: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;
}
