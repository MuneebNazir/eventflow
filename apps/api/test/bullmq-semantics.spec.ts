import { Queue, QueueEvents, UnrecoverableError, Worker } from 'bullmq';

/**
 * Pins down the BullMQ behaviour the events processor relies on (bullmq
 * 6.9.3), against the test Redis db. The processor numbers attempts as
 * `job.attemptsMade + 1`; these tests show why.
 */
describe('BullMQ attempt counting', () => {
  const connection = { url: process.env.REDIS_URL as string };
  const queueName = 'semantics-test';
  let queue: Queue;
  let queueEvents: QueueEvents;
  let worker: Worker | undefined;

  beforeAll(async () => {
    queue = new Queue(queueName, { connection });
    queueEvents = new QueueEvents(queueName, { connection });
    await queueEvents.waitUntilReady();
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
  });

  afterEach(async () => {
    await worker?.close();
    worker = undefined;
  });

  afterAll(async () => {
    await queueEvents.close();
    await queue.obliterate({ force: true });
    await queue.close();
  });

  it('attemptsMade is 0 inside the processor on the first run and counts failed attempts', async () => {
    const seen: Array<{ attemptsMade: number; attemptsStarted: number }> = [];
    worker = new Worker(
      queueName,
      async (job) => {
        seen.push({
          attemptsMade: job.attemptsMade,
          attemptsStarted: job.attemptsStarted,
        });
        if (seen.length < 3) throw new Error(`fail ${seen.length}`);
        return 'done';
      },
      { connection },
    );
    const job = await queue.add(
      'count',
      {},
      { attempts: 3, backoff: { type: 'exponential', delay: 10 } },
    );

    await job.waitUntilFinished(queueEvents, 10_000);

    expect(seen).toEqual([
      { attemptsMade: 0, attemptsStarted: 1 },
      { attemptsMade: 1, attemptsStarted: 2 },
      { attemptsMade: 2, attemptsStarted: 3 },
    ]);
    const finished = await queue.getJob(job.id as string);
    // Once the job has finished, attemptsMade also counts the successful
    // attempt: it is incremented when an attempt ends, success or failure.
    expect(finished?.attemptsMade).toBe(3);
    expect(await finished?.getState()).toBe('completed');
  });

  it('fails the job after the last attempt with attemptsMade equal to attempts', async () => {
    let runs = 0;
    worker = new Worker(
      queueName,
      async (): Promise<void> => {
        runs += 1;
        throw new Error('always');
      },
      { connection },
    );
    const job = await queue.add(
      'exhaust',
      {},
      { attempts: 3, backoff: { type: 'exponential', delay: 10 } },
    );

    await expect(job.waitUntilFinished(queueEvents, 10_000)).rejects.toThrow(
      'always',
    );
    const failed = await queue.getJob(job.id as string);
    expect(runs).toBe(3);
    expect(failed?.attemptsMade).toBe(3);
    expect(await failed?.getState()).toBe('failed');
  });

  it('UnrecoverableError on the first run skips the remaining attempts', async () => {
    let runs = 0;
    worker = new Worker(
      queueName,
      async (): Promise<void> => {
        runs += 1;
        throw new UnrecoverableError('do not retry');
      },
      { connection },
    );
    const job = await queue.add(
      'unrecoverable',
      {},
      { attempts: 3, backoff: { type: 'exponential', delay: 10 } },
    );

    await expect(job.waitUntilFinished(queueEvents, 10_000)).rejects.toThrow(
      'do not retry',
    );
    const failed = await queue.getJob(job.id as string);
    expect(runs).toBe(1);
    expect(failed?.attemptsMade).toBe(1);
    expect(await failed?.getState()).toBe('failed');
  });
});
