import { Module } from '@nestjs/common';
import { UserService } from './user.service';
import { UserController } from './user.controller';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from './entities/user.entity';
import { AuthIdentity } from '../auth/entities/auth-identity';
import { ProfileModule } from '../profile/profile.module';

@Module({
  // AuthIdentity is registered here, not only in AuthModule: UserService owns
  // creating and replacing the password identity, and importing AuthModule for
  // it would be a cycle — AuthModule already imports this one.
  imports: [TypeOrmModule.forFeature([User, AuthIdentity]), ProfileModule],
  controllers: [UserController],
  providers: [UserService],
  exports: [UserService],
})
export class UserModule {}
