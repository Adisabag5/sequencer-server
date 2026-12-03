import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  OneToMany,
  JoinColumn,
  Index,
} from 'typeorm';
import { ApiProperty } from '@nestjs/swagger';
import { User } from '../../user/entities/user.entity';
import { Beat } from '../../beat/entities/beat.entity';

@Entity('collections')
@Index(['userId', 'name'], { unique: true })
export class Collection {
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

  @ApiProperty({
    minLength: 1,
    maxLength: 60,
    example: 'Lo-fi',
    description: 'Unique per user, so two users may both have "Lo-fi".',
  })
  @Column({ length: 60 })
  name!: string;

  @ApiProperty({ maxLength: 280, nullable: true, type: String })
  @Column({ type: 'varchar', length: 280, nullable: true })
  description!: string | null;

  @OneToMany(() => Beat, (beat) => beat.collection)
  beats!: Beat[];

  @ApiProperty()
  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @ApiProperty()
  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}
