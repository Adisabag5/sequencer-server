import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { InjectRepository } from '@nestjs/typeorm';
import { User } from './entities/user.entity';
import { AuthIdentity } from '../auth/entities/auth-identity';
import { AuthProvider } from '../auth/enums/auth-provider.enum';
import { ProfileService } from '../profile/profile.service';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto';
import { paginate, Paginated } from '../common/pagination';
import { DataSource, EntityManager, Repository } from 'typeorm';
import * as bcrypt from 'bcrypt';

@Injectable()
export class UserService {
  constructor(
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(AuthIdentity)
    private readonly identityRepo: Repository<AuthIdentity>,
    private readonly dataSource: DataSource,
    private readonly profileService: ProfileService,
  ) {}

  async create(createUserDto: CreateUserDto) {
    const { email, password } = createUserDto;
    const existing = await this.userRepo.findOneBy({ email });

    if (existing) throw new ConflictException('Email already registered');

    const passwordHash = await bcrypt.hash(password, 10);

    return this.dataSource.transaction(async (manager) => {
      const user = await manager.save(
        manager.create(User, { email, emailVerifiedAt: null }),
      );
      await this.profileService.createForUser(manager, user.id, user.email);
      // In the same transaction as the user, for the same reason the profile
      // is: a committed user with no identity is an account nobody can sign
      // in to, and nothing in the app would ever notice.
      await manager.save(
        manager.create(AuthIdentity, {
          userId: user.id,
          provider: AuthProvider.PASSWORD,
          providerUserId: null,
          passwordHash,
        }),
      );

      return user;
    });
  }

  findAll(query: PaginationQueryDto): Promise<Paginated<User>> {
    return paginate(this.userRepo, query, { order: { id: 'ASC' } });
  }

  findByEmail(email: string) {
    return this.userRepo.findOneBy({ email });
  }

  /**
   * The account behind an email address together with its password hash, or
   * null — which is also the answer when the address exists but has no password
   * identity, as a Google-only account will not.
   *
   * Returns null rather than throwing, exactly as findByEmail does, because
   * signin needs "no" to be indistinguishable from "wrong password".
   */
  async findForPasswordLogin(
    email: string,
  ): Promise<{ user: User; passwordHash: string } | null> {
    const user = await this.userRepo.findOneBy({ email });
    if (!user) return null;

    const identity = await this.identityRepo.findOneBy({
      userId: user.id,
      provider: AuthProvider.PASSWORD,
    });
    if (!identity?.passwordHash) return null;

    return { user, passwordHash: identity.passwordHash };
  }

  async findOne(id: string) {
    const user = await this.userRepo.findOneBy({ id });
    if (!user) throw new NotFoundException(`User ${id} not found`);

    return user;
  }

  /**
   * The admin edit.
   *
   * Every read it decides from happens inside the transaction, under a write
   * lock on the account row, because the address and its verification are one
   * fact and something else is writing the other half of it: redeeming a
   * verification link sets `email_verified_at` for the address the row had
   * when the link was mailed. Decided from a read taken outside the lock, the
   * interleaving is admin reads the row (unverified) -> redemption commits
   * `email_verified_at` -> admin commits the new address, and since a diffed
   * save only writes the columns it saw change, the timestamp redemption just
   * set stays behind on an address nobody proved. That is the bypass the reset
   * below exists to close, reached from a third side.
   *
   * So the row is re-read `FOR UPDATE`, and the new address and the cleared
   * timestamp go out as one explicit UPDATE naming both columns, rather than
   * as whatever a diff against a stale copy happens to contain.
   */
  async update(id: string, updateUserDto: UpdateUserDto) {
    const { email, password } = updateUserDto;

    // Hashed before the transaction opens, not inside it. bcrypt at 10 rounds
    // is deliberately ~100ms of CPU, and spending it with a row locked is lock
    // time bought for nothing.
    const passwordHash = password ? await bcrypt.hash(password, 10) : null;

    // One transaction, because the account row and the credential are one
    // change. Separately, a password write that failed left the email change
    // committed — and a request that reported failure had in fact changed the
    // address, cleared its verification, and kept the old password.
    return this.dataSource.transaction(async (manager) => {
      const user = await manager.findOne(User, {
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });

      if (!user) throw new NotFoundException(`User ${id} not found`);

      if (email && email !== user.email) {
        const taken = await manager.findOneBy(User, { email });
        if (taken) throw new ConflictException('Email already registered');

        // Both columns in one statement. A changed address is an unconfirmed
        // address: without clearing this, verification is trivially bypassed —
        // confirm an address you own, then change it to the one you want, and
        // the account reads as verified for an address nobody proved.
        await manager.update(
          User,
          { id: user.id },
          { email, emailVerifiedAt: null },
        );

        user.email = email;
        user.emailVerifiedAt = null;
      }

      if (passwordHash) {
        await this.writePasswordIdentity(manager, user.id, passwordHash);
      }

      return user;
    });
  }

  /**
   * Sets or replaces the account's password, creating the identity if it has
   * none — which is how a Google-only account later gains a password.
   */
  async setPassword(userId: string, password: string): Promise<void> {
    await this.writePasswordIdentity(
      this.identityRepo.manager,
      userId,
      await bcrypt.hash(password, 10),
    );
  }

  /**
   * One upsert, not read-then-insert.
   *
   * `(user_id, provider)` is a unique index, so two first-time password writes
   * racing — an account gaining a password while an admin sets one — would both
   * see no row and both insert, and the loser got a duplicate-key error
   * surfacing as a 500 instead of a password change. `INSERT ... ON DUPLICATE
   * KEY UPDATE` is decided by the database, which is the only place that can
   * decide it.
   */
  private async writePasswordIdentity(
    manager: EntityManager,
    userId: string,
    passwordHash: string,
  ): Promise<void> {
    await manager.upsert(
      AuthIdentity,
      {
        userId,
        provider: AuthProvider.PASSWORD,
        providerUserId: null,
        passwordHash,
      },
      ['userId', 'provider'],
    );
  }

  /**
   * Marks the account's address confirmed. Idempotent: clicking a link twice is
   * refused by the token, not here, and re-confirming is harmless either way.
   */
  async markEmailVerified(id: string): Promise<void> {
    await this.userRepo.update({ id }, { emailVerifiedAt: new Date() });
  }

  async remove(id: string) {
    const result = await this.userRepo.delete(id);
    if (result.affected === 0)
      throw new NotFoundException(`User ${id} not found`);
  }
}
