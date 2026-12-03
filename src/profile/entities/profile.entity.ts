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

  @ApiProperty({
    minLength: 3,
    maxLength: 30,
    pattern: '^[a-z0-9_]+$',
    example: 'adi',
    description: 'Unique. Allocated from the email local part at signup.',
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
