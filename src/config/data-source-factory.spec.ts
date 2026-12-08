import { DataSource, DataSourceOptions } from 'typeorm';
import { createDataSource } from './data-source-factory';
import { assertPasswordHashesMoved } from './legacy-password-column';

jest.mock('typeorm', () => ({ DataSource: jest.fn() }));
jest.mock('./legacy-password-column', () => ({
  assertPasswordHashesMoved: jest.fn(),
}));

const DataSourceMock = DataSource as unknown as jest.Mock;
const assertMoved = assertPasswordHashesMoved as jest.Mock;

/**
 * The boot path that holds `synchronize` off until the database has been
 * inspected. Its failure handling matters more than it looks: `TypeOrmModule`
 * retries a failing `dataSourceFactory`, so anything thrown from here is
 * thrown ten times by default.
 */
describe('createDataSource', () => {
  /** Every call, in order, so a test can assert what ran before what. */
  let calls: string[];
  let instance: {
    initialize: jest.Mock;
    synchronize: jest.Mock;
    destroy: jest.Mock;
  };

  const options = (synchronize: boolean) =>
    ({ type: 'mysql', synchronize }) as unknown as DataSourceOptions;

  beforeEach(() => {
    calls = [];
    instance = {
      initialize: jest.fn(() => {
        calls.push('initialize');
        return Promise.resolve(instance);
      }),
      synchronize: jest.fn(() => {
        calls.push('synchronize');
        return Promise.resolve();
      }),
      destroy: jest.fn(() => {
        calls.push('destroy');
        return Promise.resolve();
      }),
    };

    DataSourceMock.mockReset();
    DataSourceMock.mockImplementation(() => instance);
    assertMoved.mockReset();
    assertMoved.mockImplementation(() => {
      calls.push('check');
      return Promise.resolve();
    });
  });

  it('connects with synchronize off, however the options came in', async () => {
    await createDataSource(options(true));

    // The whole point: `initialize()` is where the rewrite happens, so it must
    // not be asked for until the column check has had its say.
    expect(DataSourceMock).toHaveBeenCalledWith(
      expect.objectContaining({ synchronize: false }),
    );
  });

  it('checks the database before rewriting its schema', async () => {
    await createDataSource(options(true));

    expect(calls).toEqual(['initialize', 'check', 'synchronize']);
  });

  it('does not rewrite the schema when the options did not ask for it', async () => {
    // Production: the schema comes from migrations, applied during initialize().
    await createDataSource(options(false));

    expect(calls).toEqual(['initialize', 'check']);
  });

  it('returns the connected data source, pool open, on success', async () => {
    await expect(createDataSource(options(false))).resolves.toBe(instance);
    expect(instance.destroy).not.toHaveBeenCalled();
  });

  it('destroys the pool when the legacy-column check refuses', async () => {
    const refusal = new Error('still has users.password_hash');
    assertMoved.mockRejectedValue(refusal);

    await expect(createDataSource(options(true))).rejects.toBe(refusal);

    // Without this, every one of TypeOrmModule's retries leaves a live pool
    // behind against a database the app has already refused to serve.
    expect(instance.destroy).toHaveBeenCalledTimes(1);
    expect(instance.synchronize).not.toHaveBeenCalled();
  });

  it('destroys the pool when the schema rewrite itself fails', async () => {
    const failure = new Error('synchronize blew up');
    instance.synchronize.mockRejectedValue(failure);

    await expect(createDataSource(options(true))).rejects.toBe(failure);
    expect(instance.destroy).toHaveBeenCalledTimes(1);
  });

  it('reports the real failure even when closing the pool also fails', async () => {
    const refusal = new Error('still has users.password_hash');
    assertMoved.mockRejectedValue(refusal);
    instance.destroy.mockRejectedValue(new Error('could not close the pool'));

    // The refusal names the command that fixes the database. Replacing it with
    // a teardown error would hide the only message worth reading.
    await expect(createDataSource(options(true))).rejects.toBe(refusal);
  });

  it('lets a failed connect through untouched', async () => {
    const connectFailure = new Error('ECONNREFUSED');
    instance.initialize.mockRejectedValue(connectFailure);

    await expect(createDataSource(options(true))).rejects.toBe(connectFailure);
    // Nothing was initialized, so there is no pool to close.
    expect(instance.destroy).not.toHaveBeenCalled();
  });
});
