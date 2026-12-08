import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ConflictException, NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { UserService } from './user.service';
import { User } from './entities/user.entity';
import { Role } from '../auth/enums/roles.enum';
import { DataSource } from 'typeorm';
import { ProfileService } from '../profile/profile.service';
import { AuthIdentity } from '../auth/entities/auth-identity';
import { AuthProvider } from '../auth/enums/auth-provider.enum';

describe('UserService', () => {
  let service: UserService;
  let repo: {
    find: jest.Mock;
    findOneBy: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    delete: jest.Mock;
  };

  let manager: {
    create: jest.Mock;
    save: jest.Mock;
    upsert: jest.Mock;
    findOne: jest.Mock;
    findOneBy: jest.Mock;
    update: jest.Mock;
  };
  let profileService: { createForUser: jest.Mock };
  let identityRepo: {
    findOneBy: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    manager: { upsert: jest.Mock };
  };
  /** Everything handed to a save(), in order, so a test can read it back. */
  let saved: unknown[];
  /** Every upserted identity, in order. */
  let upserted: Record<string, unknown>[];
  /** Every manager.update(User, ...), as [criteria, values]. */
  let userUpdates: Record<string, unknown>[][];

  const existingUser = (): User =>
    Object.assign(new User(), {
      id: '1',
      email: 'taken@example.com',
      role: Role.USER,
      emailVerifiedAt: null,
      createdAt: new Date(),
    });

  const passwordIdentity = (): AuthIdentity =>
    Object.assign(new AuthIdentity(), {
      id: '1',
      userId: '1',
      provider: AuthProvider.PASSWORD,
      providerUserId: null,
      passwordHash: 'stored-hash',
      createdAt: new Date(),
    });

  beforeEach(async () => {
    repo = {
      find: jest.fn(),
      findOneBy: jest.fn(),
      create: jest.fn((dto: Partial<User>): User =>
        Object.assign(new User(), dto),
      ),
      save: jest.fn((user: User): Promise<User> => Promise.resolve(user)),
      delete: jest.fn(),
    };

    saved = [];
    upserted = [];
    userUpdates = [];
    manager = {
      create: jest.fn(
        (entity: unknown, dto: Record<string, unknown>): unknown =>
          Object.assign(
            entity === AuthIdentity ? new AuthIdentity() : new User(),
            dto,
          ),
      ),
      save: jest.fn((entity: User | AuthIdentity): Promise<unknown> => {
        entity.id ||= '1';
        saved.push(entity);
        return Promise.resolve(entity);
      }),
      // Stands in for INSERT ... ON DUPLICATE KEY UPDATE: whether a row is
      // there is the database's business, so the fake records the write and
      // does not branch on it either.
      upsert: jest.fn((entity: unknown, values: Record<string, unknown>) => {
        upserted.push(values);
        return Promise.resolve({ identifiers: [], generatedMaps: [], raw: {} });
      }),
      // The admin edit reads and writes entirely through the transaction's
      // manager now, so the fakes for those live here rather than on the
      // repository.
      findOne: jest.fn(),
      findOneBy: jest.fn().mockResolvedValue(null),
      update: jest.fn((entity: unknown, criteria: unknown, values: unknown) => {
        userUpdates.push([
          criteria as Record<string, unknown>,
          values as Record<string, unknown>,
        ]);
        return Promise.resolve({ affected: 1, generatedMaps: [], raw: {} });
      }),
    };
    identityRepo = {
      findOneBy: jest.fn().mockResolvedValue(null),
      create: jest.fn((dto: Partial<AuthIdentity>): AuthIdentity =>
        Object.assign(new AuthIdentity(), dto),
      ),
      save: jest.fn((row: AuthIdentity): Promise<AuthIdentity> => {
        saved.push(row);
        return Promise.resolve(row);
      }),
      // setPassword goes through the repository's own manager.
      manager: {
        upsert: jest.fn((entity: unknown, values: Record<string, unknown>) => {
          upserted.push(values);
          return Promise.resolve({
            identifiers: [],
            generatedMaps: [],
            raw: {},
          });
        }),
      },
    };
    profileService = { createForUser: jest.fn().mockResolvedValue({}) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserService,
        { provide: getRepositoryToken(User), useValue: repo },
        { provide: getRepositoryToken(AuthIdentity), useValue: identityRepo },
        {
          provide: DataSource,
          useValue: {
            transaction: (cb: (m: unknown) => unknown) => cb(manager),
          },
        },
        { provide: ProfileService, useValue: profileService },
      ],
    }).compile();

    service = module.get<UserService>(UserService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('create', () => {
    it('rejects a duplicate email with 409', async () => {
      repo.findOneBy.mockResolvedValue(existingUser());

      await expect(
        service.create({ email: 'taken@example.com', password: 'password123' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('stores a hash on the identity, never the plain password', async () => {
      repo.findOneBy.mockResolvedValue(null);

      const created = await service.create({
        email: 'new@example.com',
        password: 'password123',
      });

      const identity = saved.find(
        (row): row is AuthIdentity => row instanceof AuthIdentity,
      )!;
      expect(identity.provider).toBe(AuthProvider.PASSWORD);
      expect(identity.providerUserId).toBeNull();
      expect(identity.passwordHash).not.toBe('password123');
      expect(await bcrypt.compare('password123', identity.passwordHash!)).toBe(
        true,
      );

      // ...and nothing resembling a credential is left on the user row.
      expect(JSON.stringify(created)).not.toContain('password');
      expect(created).toBeInstanceOf(User);
      expect(created.role).toBe(Role.USER);
    });

    it('creates the identity in the same transaction as the user', async () => {
      repo.findOneBy.mockResolvedValue(null);

      await service.create({
        email: 'new@example.com',
        password: 'password123',
      });

      // Through the transaction's manager, not the repository: a committed user
      // with no identity is an account nobody can sign in to.
      expect(identityRepo.save).not.toHaveBeenCalled();
      expect(manager.create).toHaveBeenCalledWith(
        AuthIdentity,
        expect.objectContaining({ provider: AuthProvider.PASSWORD }),
      );
    });

    it('creates the profile in the same transaction', async () => {
      repo.findOneBy.mockResolvedValue(null);

      const created = await service.create({
        email: 'new@example.com',
        password: 'password123',
      });

      expect(profileService.createForUser).toHaveBeenCalledWith(
        manager,
        created.id,
        created.email,
      );
    });
  });

  describe('findOne', () => {
    it('throws 404 when the user is missing', async () => {
      repo.findOneBy.mockResolvedValue(null);

      await expect(service.findOne('999')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('returns the user when it exists', async () => {
      const user = existingUser();
      repo.findOneBy.mockResolvedValue(user);

      await expect(service.findOne('1')).resolves.toBe(user);
    });
  });

  describe('update', () => {
    it('throws 404 when the user is missing', async () => {
      manager.findOne.mockResolvedValue(null);

      await expect(
        service.update('999', { email: 'whatever@example.com' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('reads the account FOR UPDATE, inside the transaction', async () => {
      manager.findOne.mockResolvedValue(existingUser());

      await service.update('1', { email: 'new@example.com' });

      // The lock is what makes the clear below safe. Decided from an unlocked
      // read, a verification committing between the read and the write
      // survives onto the new address — see the method's comment.
      expect(manager.findOne).toHaveBeenCalledWith(User, {
        where: { id: '1' },
        lock: { mode: 'pessimistic_write' },
      });
      expect(repo.findOneBy).not.toHaveBeenCalled();
    });

    it('throws 409 when the new email belongs to someone else', async () => {
      manager.findOne.mockResolvedValue(existingUser());
      manager.findOneBy.mockResolvedValue(
        Object.assign(new User(), { id: '2' }),
      );

      await expect(
        service.update('1', { email: 'someone-else@example.com' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(manager.update).not.toHaveBeenCalled();
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('writes a new password hash, never the password', async () => {
      manager.findOne.mockResolvedValue(existingUser());
      identityRepo.findOneBy.mockResolvedValue(passwordIdentity());

      await service.update('1', { password: 'brand-new-pass' });

      expect(upserted).toHaveLength(1);
      const hash = upserted[0].passwordHash as string;
      expect(hash).not.toBe('brand-new-pass');
      expect(hash).not.toBe('stored-hash');
      expect(await bcrypt.compare('brand-new-pass', hash)).toBe(true);
    });

    it('writes the identity through ONE upsert, whether or not it exists', async () => {
      manager.findOne.mockResolvedValue(existingUser());
      // No row, which used to mean a separate INSERT path. Two of those
      // racing both saw nothing and both inserted, and the loser got a
      // duplicate-key 500 instead of a password change.
      identityRepo.findOneBy.mockResolvedValue(null);

      await service.update('1', { password: 'first-password' });

      expect(manager.upsert).toHaveBeenCalledTimes(1);
      expect(upserted[0]).toMatchObject({
        userId: '1',
        provider: AuthProvider.PASSWORD,
        providerUserId: null,
      });
      expect(
        await bcrypt.compare(
          'first-password',
          upserted[0].passwordHash as string,
        ),
      ).toBe(true);
      // Nothing read first: the database decides whether this is an insert.
      expect(identityRepo.findOneBy).not.toHaveBeenCalled();
    });

    it('changes the address and the password in one transaction', async () => {
      manager.findOne.mockResolvedValue(existingUser());

      await service.update('1', {
        email: 'new@example.com',
        password: 'brand-new-pass',
      });

      // Both writes go through the transaction's manager. Separately, a failed
      // password write left the address changed and its verification cleared
      // on a request that reported failure.
      expect(manager.update).toHaveBeenCalledTimes(1);
      expect(manager.upsert).toHaveBeenCalledTimes(1);
      expect(repo.save).not.toHaveBeenCalled();
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('writes the new address and the cleared timestamp as one statement', async () => {
      const user = Object.assign(existingUser(), {
        emailVerifiedAt: new Date(),
      });
      manager.findOne.mockResolvedValue(user);

      await service.update('1', { email: 'moved@example.com' });

      // Named columns, not a diff against the copy that was read. A diffed
      // save writes only what it saw change, so an `email_verified_at` set by
      // a redemption committing mid-request would simply not be in the
      // UPDATE — and would survive onto an address nobody proved.
      expect(userUpdates).toEqual([
        [{ id: '1' }, { email: 'moved@example.com', emailVerifiedAt: null }],
      ]);
    });

    it('clears email_verified_at on the entity it hands back too', async () => {
      const user = Object.assign(existingUser(), {
        emailVerifiedAt: new Date(),
      });
      manager.findOne.mockResolvedValue(user);

      const updated = await service.update('1', { email: 'moved@example.com' });

      expect(updated.email).toBe('moved@example.com');
      expect(updated.emailVerifiedAt).toBeNull();
    });

    it('touches neither column when the address is unchanged', async () => {
      const user = Object.assign(existingUser(), {
        emailVerifiedAt: new Date(),
      });
      manager.findOne.mockResolvedValue(user);

      await service.update('1', { email: user.email });

      expect(manager.update).not.toHaveBeenCalled();
      expect(user.emailVerifiedAt).not.toBeNull();
    });
  });

  describe('findForPasswordLogin', () => {
    it('returns the user and the hash off the PASSWORD identity', async () => {
      const user = existingUser();
      repo.findOneBy.mockResolvedValue(user);
      identityRepo.findOneBy.mockResolvedValue(passwordIdentity());

      await expect(
        service.findForPasswordLogin('taken@example.com'),
      ).resolves.toEqual({ user, passwordHash: 'stored-hash' });
    });

    it('returns null for an unknown address', async () => {
      repo.findOneBy.mockResolvedValue(null);

      await expect(
        service.findForPasswordLogin('ghost@example.com'),
      ).resolves.toBeNull();
    });

    it('returns null when the account has no password identity', async () => {
      // What a Google-only account looks like. Indistinguishable from "no such
      // address" on purpose, so signin cannot be used to find out which it was.
      repo.findOneBy.mockResolvedValue(existingUser());
      identityRepo.findOneBy.mockResolvedValue(null);

      await expect(
        service.findForPasswordLogin('taken@example.com'),
      ).resolves.toBeNull();
    });

    it('returns null when the identity carries no hash', async () => {
      repo.findOneBy.mockResolvedValue(existingUser());
      identityRepo.findOneBy.mockResolvedValue(
        Object.assign(passwordIdentity(), { passwordHash: null }),
      );

      await expect(
        service.findForPasswordLogin('taken@example.com'),
      ).resolves.toBeNull();
    });
  });

  describe('remove', () => {
    it('throws 404 when nothing was deleted', async () => {
      repo.delete.mockResolvedValue({ affected: 0 });

      await expect(service.remove('999')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('resolves when a row was deleted', async () => {
      repo.delete.mockResolvedValue({ affected: 1 });

      await expect(service.remove('1')).resolves.toBeUndefined();
    });
  });
});
