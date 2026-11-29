import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KlineChangeBuffer, KlineWriteResult, KlineWriter, MinuteKlineChange } from "../shared/oiParser.types.js";
import { createKlineFlusher } from "./klineFlusher.js";

const FLUSH_INTERVAL_MS = 1000;
const WRITE_RESULT: KlineWriteResult = { upsertRowCount: 3, updateOnlyRowCount: 1, durationMs: 12 };

function createChange(symbol: string): MinuteKlineChange {
  return { symbol, time: 1_795_850_100_000, open: 10, high: 12, low: 9, close: 11, isCreationAllowed: true };
}

function createFakeBuffer(initialChangeList: MinuteKlineChange[]): KlineChangeBuffer {
  let pendingChangeList = [...initialChangeList];

  return {
    addChangeList: (changeList) => {
      pendingChangeList.push(...changeList);
    },
    takeAll: () => {
      const taken = pendingChangeList;
      pendingChangeList = [];

      return taken;
    },
    restoreChangeList: (changeList) => {
      pendingChangeList = [...changeList, ...pendingChangeList];
    },
    getPendingCount: () => pendingChangeList.length,
  };
}

function createFakeWriter(implementation: KlineWriter["writeChangeList"]) {
  const writeChangeList = vi.fn(implementation);
  const writer: KlineWriter = { verifySchema: vi.fn(), writeChangeList, close: vi.fn() };

  return { writer, writeChangeList };
}

function createEvents() {
  return { onWriteSucceeded: vi.fn(), onWriteFailed: vi.fn() };
}

describe("createKlineFlusher", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not write and sends no events when the buffer is empty", async () => {
    const { writer, writeChangeList } = createFakeWriter(() => Promise.resolve(WRITE_RESULT));
    const events = createEvents();
    const flusher = createKlineFlusher({
      buffer: createFakeBuffer([]),
      writer,
      flushIntervalMs: FLUSH_INTERVAL_MS,
      events,
    });

    flusher.start();
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS * 3);

    expect(writeChangeList).not.toHaveBeenCalled();
    expect(events.onWriteSucceeded).not.toHaveBeenCalled();
    expect(events.onWriteFailed).not.toHaveBeenCalled();

    await flusher.stop();
  });

  it("writes the buffered changes and reports the result", async () => {
    const changeList = [createChange("AAAUSDT"), createChange("BBBUSDT")];
    const { writer, writeChangeList } = createFakeWriter(() => Promise.resolve(WRITE_RESULT));
    const events = createEvents();
    const buffer = createFakeBuffer(changeList);
    const flusher = createKlineFlusher({ buffer, writer, flushIntervalMs: FLUSH_INTERVAL_MS, events });

    flusher.start();
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

    expect(writeChangeList).toHaveBeenCalledExactlyOnceWith(changeList);
    expect(events.onWriteSucceeded).toHaveBeenCalledExactlyOnceWith(WRITE_RESULT);
    expect(events.onWriteFailed).not.toHaveBeenCalled();
    expect(buffer.getPendingCount()).toBe(0);

    await flusher.stop();
  });

  it("returns the batch to the buffer on failure and retries on the next pass", async () => {
    const changeList = [createChange("AAAUSDT")];
    const failure = new Error("connection lost");
    const writeChangeList = vi.fn<KlineWriter["writeChangeList"]>();
    writeChangeList.mockRejectedValueOnce(failure).mockResolvedValue(WRITE_RESULT);
    const { writer } = createFakeWriter(writeChangeList);
    const events = createEvents();
    const buffer = createFakeBuffer(changeList);
    const flusher = createKlineFlusher({ buffer, writer, flushIntervalMs: FLUSH_INTERVAL_MS, events });

    flusher.start();
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

    expect(events.onWriteFailed).toHaveBeenCalledExactlyOnceWith(failure);
    expect(buffer.getPendingCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

    expect(writeChangeList).toHaveBeenCalledTimes(2);
    expect(writeChangeList).toHaveBeenLastCalledWith(changeList);
    expect(events.onWriteSucceeded).toHaveBeenCalledExactlyOnceWith(WRITE_RESULT);
    expect(buffer.getPendingCount()).toBe(0);

    await flusher.stop();
  });

  it("never starts a second write while the first one is still running", async () => {
    let finishWrite: (result: KlineWriteResult) => void = () => undefined;
    const { writer, writeChangeList } = createFakeWriter(
      () =>
        new Promise<KlineWriteResult>((resolve) => {
          finishWrite = resolve;
        }),
    );
    const buffer = createFakeBuffer([createChange("AAAUSDT")]);
    const flusher = createKlineFlusher({ buffer, writer, flushIntervalMs: FLUSH_INTERVAL_MS, events: createEvents() });

    flusher.start();
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);
    buffer.addChangeList([createChange("BBBUSDT")]);
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS * 5);

    expect(writeChangeList).toHaveBeenCalledTimes(1);

    finishWrite(WRITE_RESULT);
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

    expect(writeChangeList).toHaveBeenCalledTimes(2);

    finishWrite(WRITE_RESULT);
    await flusher.stop();
  });

  it("waits for the running write on stop, makes one last pass and then stays idle", async () => {
    let finishFirstWrite: (result: KlineWriteResult) => void = () => undefined;
    const writeChangeList = vi.fn<KlineWriter["writeChangeList"]>();
    writeChangeList
      .mockImplementationOnce(
        () =>
          new Promise<KlineWriteResult>((resolve) => {
            finishFirstWrite = resolve;
          }),
      )
      .mockResolvedValue(WRITE_RESULT);
    const { writer } = createFakeWriter(writeChangeList);
    const events = createEvents();
    const buffer = createFakeBuffer([createChange("AAAUSDT")]);
    const flusher = createKlineFlusher({ buffer, writer, flushIntervalMs: FLUSH_INTERVAL_MS, events });

    flusher.start();
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);
    buffer.addChangeList([createChange("BBBUSDT")]);

    let isStopped = false;
    const stopPromise = flusher.stop().then(() => {
      isStopped = true;
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(isStopped).toBe(false);
    expect(writeChangeList).toHaveBeenCalledTimes(1);

    finishFirstWrite(WRITE_RESULT);
    await stopPromise;

    expect(writeChangeList).toHaveBeenCalledTimes(2);
    expect(writeChangeList).toHaveBeenLastCalledWith([createChange("BBBUSDT")]);
    expect(events.onWriteSucceeded).toHaveBeenCalledTimes(2);

    buffer.addChangeList([createChange("CCCUSDT")]);
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS * 5);

    expect(writeChangeList).toHaveBeenCalledTimes(2);
  });

  it("returns the batch to the buffer when the last pass on stop fails, without retries", async () => {
    const failure = new Error("database is down");
    const { writer, writeChangeList } = createFakeWriter(() => Promise.reject(failure));
    const events = createEvents();
    const buffer = createFakeBuffer([createChange("AAAUSDT")]);
    const flusher = createKlineFlusher({ buffer, writer, flushIntervalMs: FLUSH_INTERVAL_MS, events });

    flusher.start();
    await flusher.stop();
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS * 5);

    expect(writeChangeList).toHaveBeenCalledTimes(1);
    expect(events.onWriteFailed).toHaveBeenCalledExactlyOnceWith(failure);
    expect(buffer.getPendingCount()).toBe(1);
  });

  it("keeps running when an event handler throws", async () => {
    const { writer } = createFakeWriter(() => Promise.resolve(WRITE_RESULT));
    const events = {
      onWriteSucceeded: vi.fn(() => {
        throw new Error("handler failed");
      }),
      onWriteFailed: vi.fn(),
    };
    const buffer = createFakeBuffer([createChange("AAAUSDT")]);
    const flusher = createKlineFlusher({ buffer, writer, flushIntervalMs: FLUSH_INTERVAL_MS, events });

    flusher.start();
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);
    buffer.addChangeList([createChange("BBBUSDT")]);
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

    expect(events.onWriteSucceeded).toHaveBeenCalledTimes(2);
    expect(events.onWriteFailed).not.toHaveBeenCalled();
    expect(buffer.getPendingCount()).toBe(0);

    await flusher.stop();
  });

  it("keeps running when the failure handler throws", async () => {
    const writeChangeList = vi.fn<KlineWriter["writeChangeList"]>();
    writeChangeList.mockRejectedValueOnce(new Error("boom")).mockResolvedValue(WRITE_RESULT);
    const { writer } = createFakeWriter(writeChangeList);
    const events = {
      onWriteSucceeded: vi.fn(),
      onWriteFailed: vi.fn(() => {
        throw new Error("handler failed");
      }),
    };
    const buffer = createFakeBuffer([createChange("AAAUSDT")]);
    const flusher = createKlineFlusher({ buffer, writer, flushIntervalMs: FLUSH_INTERVAL_MS, events });

    flusher.start();
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS * 2);

    expect(events.onWriteSucceeded).toHaveBeenCalledExactlyOnceWith(WRITE_RESULT);
    expect(buffer.getPendingCount()).toBe(0);

    await flusher.stop();
  });

  it("reports a failure and keeps running when taking the batch from the buffer throws", async () => {
    const failure = new Error("take failed");
    const { writer, writeChangeList } = createFakeWriter(() => Promise.resolve(WRITE_RESULT));
    const events = createEvents();
    const buffer = createFakeBuffer([createChange("AAAUSDT")]);
    const takeAll = vi.spyOn(buffer, "takeAll");
    takeAll.mockImplementationOnce(() => {
      throw failure;
    });
    const flusher = createKlineFlusher({ buffer, writer, flushIntervalMs: FLUSH_INTERVAL_MS, events });

    flusher.start();
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

    expect(events.onWriteFailed).toHaveBeenCalledExactlyOnceWith(failure);
    expect(writeChangeList).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

    expect(writeChangeList).toHaveBeenCalledTimes(1);
    expect(events.onWriteSucceeded).toHaveBeenCalledExactlyOnceWith(WRITE_RESULT);

    await flusher.stop();
  });

  it("reports both errors and keeps running when the write fails and returning the batch fails too", async () => {
    const writeFailure = new Error("write failed");
    const restoreFailure = new Error("restore failed");
    const writeChangeList = vi.fn<KlineWriter["writeChangeList"]>();
    writeChangeList.mockRejectedValueOnce(writeFailure).mockResolvedValue(WRITE_RESULT);
    const { writer } = createFakeWriter(writeChangeList);
    const events = createEvents();
    const buffer = createFakeBuffer([createChange("AAAUSDT")]);
    vi.spyOn(buffer, "restoreChangeList").mockImplementationOnce(() => {
      throw restoreFailure;
    });
    const flusher = createKlineFlusher({ buffer, writer, flushIntervalMs: FLUSH_INTERVAL_MS, events });

    flusher.start();
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

    expect(events.onWriteFailed).toHaveBeenCalledTimes(2);
    expect(events.onWriteFailed).toHaveBeenCalledWith(writeFailure);
    expect(events.onWriteFailed).toHaveBeenCalledWith(restoreFailure);

    buffer.addChangeList([createChange("BBBUSDT")]);
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

    expect(writeChangeList).toHaveBeenCalledTimes(2);
    expect(events.onWriteSucceeded).toHaveBeenCalledExactlyOnceWith(WRITE_RESULT);

    await flusher.stop();
  });

  it("finishes stop without rejecting when taking the batch throws", async () => {
    const failure = new Error("take failed");
    const { writer } = createFakeWriter(() => Promise.resolve(WRITE_RESULT));
    const events = createEvents();
    const buffer = createFakeBuffer([]);
    vi.spyOn(buffer, "takeAll").mockImplementation(() => {
      throw failure;
    });
    const flusher = createKlineFlusher({ buffer, writer, flushIntervalMs: FLUSH_INTERVAL_MS, events });

    flusher.start();

    await expect(flusher.stop()).resolves.toBeUndefined();
    expect(events.onWriteFailed).toHaveBeenCalledExactlyOnceWith(failure);
  });

  it("reports a stalled write every 60 seconds without starting a second write or returning the batch", async () => {
    let finishWrite: (result: KlineWriteResult) => void = () => undefined;
    const { writer, writeChangeList } = createFakeWriter(
      () =>
        new Promise<KlineWriteResult>((resolve) => {
          finishWrite = resolve;
        }),
    );
    const events = createEvents();
    const buffer = createFakeBuffer([createChange("AAAUSDT")]);
    const restoreChangeList = vi.spyOn(buffer, "restoreChangeList");
    const flusher = createKlineFlusher({ buffer, writer, flushIntervalMs: FLUSH_INTERVAL_MS, events });

    flusher.start();
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS + 150_000);

    expect(writeChangeList).toHaveBeenCalledTimes(1);
    expect(restoreChangeList).not.toHaveBeenCalled();
    expect(events.onWriteFailed).toHaveBeenCalledTimes(2);
    expect(events.onWriteFailed).toHaveBeenNthCalledWith(1, new Error("Database write has been running for 60 s"));
    expect(events.onWriteFailed).toHaveBeenNthCalledWith(2, new Error("Database write has been running for 120 s"));

    finishWrite(WRITE_RESULT);
    await vi.advanceTimersByTimeAsync(0);

    expect(events.onWriteSucceeded).toHaveBeenCalledExactlyOnceWith(WRITE_RESULT);

    await vi.advanceTimersByTimeAsync(300_000);

    expect(events.onWriteFailed).toHaveBeenCalledTimes(2);

    await flusher.stop();
  });

  it("sends no stall reports when the write finishes in time", async () => {
    const { writer } = createFakeWriter(
      () =>
        new Promise<KlineWriteResult>((resolve) => {
          setTimeout(() => {
            resolve(WRITE_RESULT);
          }, 59_000);
        }),
    );
    const events = createEvents();
    const flusher = createKlineFlusher({
      buffer: createFakeBuffer([createChange("AAAUSDT")]),
      writer,
      flushIntervalMs: FLUSH_INTERVAL_MS,
      events,
    });

    flusher.start();
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS + 59_000);
    await vi.advanceTimersByTimeAsync(300_000);

    expect(events.onWriteSucceeded).toHaveBeenCalledTimes(1);
    expect(events.onWriteFailed).not.toHaveBeenCalled();

    await flusher.stop();
  });

  it("continues regular passes after a stalled write finally finishes", async () => {
    let finishFirstWrite: (result: KlineWriteResult) => void = () => undefined;
    const writeChangeList = vi.fn<KlineWriter["writeChangeList"]>();
    writeChangeList
      .mockImplementationOnce(
        () =>
          new Promise<KlineWriteResult>((resolve) => {
            finishFirstWrite = resolve;
          }),
      )
      .mockResolvedValue(WRITE_RESULT);
    const { writer } = createFakeWriter(writeChangeList);
    const events = createEvents();
    const buffer = createFakeBuffer([createChange("AAAUSDT")]);
    const flusher = createKlineFlusher({ buffer, writer, flushIntervalMs: FLUSH_INTERVAL_MS, events });

    flusher.start();
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS + 90_000);
    finishFirstWrite(WRITE_RESULT);
    await vi.advanceTimersByTimeAsync(0);
    buffer.addChangeList([createChange("BBBUSDT")]);
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

    expect(writeChangeList).toHaveBeenCalledTimes(2);
    expect(events.onWriteSucceeded).toHaveBeenCalledTimes(2);

    await flusher.stop();
  });

  it("throws when started again after stop", async () => {
    const { writer } = createFakeWriter(() => Promise.resolve(WRITE_RESULT));
    const flusher = createKlineFlusher({
      buffer: createFakeBuffer([]),
      writer,
      flushIntervalMs: FLUSH_INTERVAL_MS,
      events: createEvents(),
    });

    flusher.start();
    await flusher.stop();

    expect(() => {
      flusher.start();
    }).toThrow(Error);
  });
});
