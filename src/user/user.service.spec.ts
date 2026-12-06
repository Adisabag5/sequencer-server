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

  let manager: { create: jest.Mock; save: jest.Mock };
  let profileService: { createForUser: jest.Mock };
  let identityRepo: {
    findOneBy: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
  };
  /** Everything handed to a save(), in order, so a test can read it back. */
  let saved: unknown[];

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
      repo.findOneBy.mockResolvedValue(null);

      await expect(
        service.update('999', { email: 'whatever@example.com' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('throws 409 when the new email belongs to someone else', async () => {
      repo.findOneBy
        .mockResolvedValueOnce(existingUser())
        .mockResolvedValueOnce(Object.assign(new User(), { id: '2' }));

      await expect(
        service.update('1', { email: 'someone-else@example.com' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('re-hashes a new password onto the existing identity', async () => {
      repo.findOneBy.mockResolvedValue(existingUser());
      const identity = passwordIdentity();
      identityRepo.findOneBy.mockResolvedValue(identity);

      await service.update('1', { password: 'brand-new-pass' });

      expect(identity.passwordHash).not.toBe('brand-new-pass');
      expect(identity.passwordHash).not.toBe('stored-hash');
      expect(
        await bcrypt.compare('brand-new-pass', identity.passwordHash!),
      ).toBe(true);
      expect(identityRepo.save).toHaveBeenCalledWith(identity);
    });

    it('creates a password identity for an account that had none', async () => {
      repo.findOneBy.mockResolvedValue(existingUser());
      identityRepo.findOneBy.mockResolvedValue(null);

      await service.update('1', { password: 'first-password' });

      const created = saved.find(
        (row): row is AuthIdentity => row instanceof AuthIdentity,
      )!;
      expect(created.provider).toBe(AuthProvider.PASSWORD);
      expect(created.userId).toBe('1');
      expect(
        await bcrypt.compare('first-password', created.passwordHash!),
      ).toBe(true);
    });

    it('clears email_verified_at when the address changes', async () => {
      const user = Object.assign(existingUser(), {
        emailVerifiedAt: new Date(),
      });
      repo.findOneBy.mockResolvedValueOnce(user).mockResolvedValueOnce(null);

      await service.update('1', { email: 'moved@example.com' });

      expect(user.email).toBe('moved@example.com');
      expect(user.emailVerifiedAt).toBeNull();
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
