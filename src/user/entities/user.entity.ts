import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
} from 'typeorm';
import { Exclude } from 'class-transformer';
import { ApiHideProperty, ApiProperty } from '@nestjs/swagger';
import { Role } from '../../auth/enums/roles.enum';

@Entity('users')
export class User {
  @ApiProperty({
    example: '1',
    description: 'A string, not a number: the column is bigint.',
  })
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id!: string;

  @ApiProperty({ format: 'email', maxLength: 100, example: 'adi@example.com' })
  @Column({
    unique: true,
    length: 100,
  })
  email!: string;

  /**
   * @Exclude() keeps this out of responses; @ApiHideProperty() keeps it out of
   * the OpenAPI document. They are separate libraries reading separate
   * metadata, so one does not imply the other — and a hash in the published
   * schema would advertise both the field and the algorithm.
   */
  @ApiHideProperty()
  @Exclude()
  @Column({ name: 'password_hash' })
  passwordHash!: string;

  @ApiProperty({
    enum: Role,
    default: Role.USER,
    description: 'Set by the column default; promoting is out of band.',
  })
  @Column({ type: 'enum', enum: Role, default: Role.USER })
  role: Role = Role.USER;

  /**
   * When the address above was confirmed, or null if it has not been.
   *
   * A timestamp rather than a boolean, because "when" answers questions a flag
   * cannot — how long an account sat unconfirmed, whether a confirmation
   * predates a change of address — and a boolean is one `!== null` away.
   *
   * Responses expose this as a boolean (`emailVerified` on /profiles/me). The
   * exact time an account was confirmed is an account detail, and nothing in
   * the client needs it.
   */
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description:
      'When the email address was confirmed; null while it has not been. An ' +
      'unverified account still works normally.',
  })
  @Column({ name: 'email_verified_at', type: 'datetime', nullable: true })
  emailVerifiedAt!: Date | null;

  @ApiProperty()
  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;
}
