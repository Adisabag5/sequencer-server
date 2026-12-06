import { Module } from '@nestjs/common';
import { JwtModule, JwtSignOptions } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { UserModule } from '../user/user.module';
import { JwtStrategy } from './strategies/jwt.strategy';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { JwtRefreshStrategy } from './strategies/jwt-refresh.strategy';
import { RefreshToken } from './entities/refresh-token';
import { EmailVerificationToken } from './entities/email-verification-token';
import { EmailVerificationService } from './email-verification.service';
import { MailModule } from '../mail/mail.module';
import { AuthIdentity } from './entities/auth-identity';
import { ExternalIdentityService } from './external-identity.service';
import { GoogleAuthModule } from './google-auth.module';
import { AppleAuthModule } from './apple-auth.module';
import { ProfileModule } from '../profile/profile.module';

@Module({
  imports: [
    UserModule,
    MailModule,
    ProfileModule,
    TypeOrmModule.forFeature([
      RefreshToken,
      EmailVerificationToken,
      AuthIdentity,
    ]),

    // Registers the Google routes only when the credentials exist; see the
    // module for why that cannot be a runtime check.
    GoogleAuthModule.register(),
    AppleAuthModule.register(),

    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.get<string>('JWT_SECRET')!,
        signOptions: {
          expiresIn: config.get<string>(
            'JWT_EXPIRES_IN',
          ) as JwtSignOptions['expiresIn'],
        },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    EmailVerificationService,
    ExternalIdentityService,
    JwtStrategy,
    JwtRefreshStrategy,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
  ],
  exports: [AuthService, EmailVerificationService, ExternalIdentityService],
})
export class AuthModule {}
