import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';
import { User } from '../../user/entities/user.entity';

/**
 * One row per verification link ever mailed.
 *
 * Deliberately the same shape as `refresh_tokens`, and for the same reason: a
 * link in a mailbox is a bearer credential. Storing only the sha256 hash means
 * a leaked database row cannot be clicked, and `used_at` means a link works
 * once — a mail thread forwarded months later is not a second chance to
 * confirm an address someone else now owns.
 *
 * Not a JWT. A JWT with these properties would need a revocation table anyway,
 * at which point the table is the design and the JWT is overhead.
 */
@Entity('email_verification_tokens')
export class EmailVerificationToken {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  @Column({ name: 'user_id', type: 'bigint' })
  userId!: string;

  /** sha256 of the mailed token, hex. Never the token itself. */
  @Index({ unique: true })
  @Column({ name: 'token_hash', length: 64 })
  tokenHash!: string;

  @Column({ name: 'expires_at', type: 'datetime' })
  expiresAt!: Date;

  /** Set the first time the link is clicked; a second click is refused. */
  @Column({ name: 'used_at', type: 'datetime', nullable: true })
  usedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;
}
