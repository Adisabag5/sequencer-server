import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ProfileModule } from './profile/profile.module';
import { CollectionModule } from './collection/collection.module';
import { BeatModule } from './beat/beat.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { UserModule } from './user/user.module';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { NodeEnv, validateEnv } from './config/env.validation';
import { AuthModule } from './auth/auth.module';
import { HealthModule } from './health/health.module';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { THROTTLERS } from './config/throttle';
import { GoogleAuthModule } from './auth/google-auth.module';
import { assertPasswordHashesMoved } from './config/legacy-password-column';

@Module({
  imports: [
    ProfileModule,
    CollectionModule,
    BeatModule,
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),

    ThrottlerModule.forRoot(THROTTLERS),

    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const isProduction =
          config.get<NodeEnv>('NODE_ENV') === NodeEnv.Production;

        return {
          type: 'mysql' as const,
          host: config.get<string>('DB_HOST'),
          port: Number(config.get('DB_PORT')),
          username: config.get<string>('DB_USER'),
          password: config.get<string>('DB_PASSWORD'),
          database: config.get<string>('DB_NAME'),
          autoLoadEntities: true,

          // synchronize rewrites the schema to match the entities on every
          // boot. That is a convenience on a throwaway dev database and data
          // loss on a real one: a renamed or removed property drops the column,
          // and the rows in it go too. Production gets reviewed SQL instead.
          synchronize: !isProduction,

          // Applied on boot in production, so a deploy cannot start serving
          // against a schema older than the code. Safe for one instance, which
          // is what a single VPS runs; revisit before scaling out.
          migrations: [__dirname + '/migrations/*{.ts,.js}'],
          migrationsRun: isProduction,
        };
      },

      // Nest's default factory is `new DataSource(options).initialize()`, and
      // `initialize()` is where `synchronize` rewrites the schema. That leaves
      // nowhere to stand between connecting and the rewrite — which is exactly
      // where the check below has to run, because the rewrite is what would
      // drop `users.password_hash` on a dev database that is one migration
      // behind. So the connect happens with `synchronize` off, the database is
      // inspected, and only then is the rewrite asked for explicitly.
      dataSourceFactory: async (options) => {
        const dataSource = new DataSource({ ...options!, synchronize: false });

        await dataSource.initialize();
        await assertPasswordHashesMoved(dataSource);

        if (options!.synchronize) await dataSource.synchronize();

        return dataSource;
      },
    }),

    UserModule,

    AuthModule,

    // Registers the Google routes only when the credentials exist; see the
    // module for why that cannot be a runtime check, and why it is registered
    // here rather than inside AuthModule.
    GoogleAuthModule.register(),

    HealthModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,

    // Global, so a new controller is rate limited the moment it exists — the
    // same reasoning as JwtAuthGuard. Opening a hole is then an explicit
    // @SkipThrottle, not an oversight.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule {}
