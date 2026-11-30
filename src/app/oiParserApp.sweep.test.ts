import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createKlineWriter } from "../database/klineWriter.js";
import { buildSweepSchedule } from "../polling/sweepSchedule.js";
import { PollModeEnum } from "../shared/oiParser.types.js";
import { createAppHarness } from "./appHarness.testHelper.js";
import type { AppHarness } from "./appHarness.testHelper.types.js";
import { buildPollStepList, createScriptedExchange } from "./scriptedExchange.testHelper.js";
import { ScriptedRequestKindEnum } from "./scriptedExchange.testHelper.types.js";
import type { ScriptedExchange } from "./scriptedExchange.testHelper.types.js";
import { createFakeAddressPauseStore, createFakeKlineWriter } from "./stubParts.testHelper.js";

vi.mock("../database/klineWriter.js", () => ({ createKlineWriter: vi.fn() }));

const START_TIME = 1_800_000_000_000;
const ADDRESS_A = "10.3.0.1";
const ADDRESS_B = "10.3.0.2";
const SYMBOL_LIST = ["AAAUSDT", "BBBUSDT"];
const WEIGHT_BUDGET_PER_ADDRESS = 6;

describe("oi parser app in sweep mode", () => {
  let exchange: ScriptedExchange;
  let harness: AppHarness;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.setSystemTime(START_TIME);
    vi.mocked(createKlineWriter).mockReturnValue(createFakeKlineWriter());
    exchange = createScriptedExchange({
      symbolList: SYMBOL_LIST,
      pollStepListBySymbol: Object.fromEntries(
        SYMBOL_LIST.map((symbol) => [
          symbol,
          buildPollStepList({ baseTime: START_TIME, openInterestList: [100, 101] }),
        ]),
      ),
    });
    harness = createAppHarness({
      databaseUrl: "postgres://oi_test:oi_test@127.0.0.1:1/oi_test",
      createAddressPauseStore: () => createFakeAddressPauseStore(),
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
      pollMode: PollModeEnum.Sweep,
      weightBudgetPerAddress: WEIGHT_BUDGET_PER_ADDRESS,
    });
  });

  afterEach(async () => {
    await harness.dispose();
    vi.useRealTimers();
  });

  it("gives every address its own sweeps at the scheduled offsets and sends nothing between them", async () => {
    const schedule = buildSweepSchedule({
      addressCount: 2,
      symbolCount: SYMBOL_LIST.length,
      budgetPerAddress: WEIGHT_BUDGET_PER_ADDRESS,
      denseWindowStartMs: 1600,
      denseWindowEndMs: 10_000,
      denseSweepSharePercent: 50,
      endGuardMs: 2000,
    });

    await harness.app.start();
    await vi.advanceTimersByTimeAsync(60_000 - 1);

    for (const [addressIndex, address] of [ADDRESS_A, ADDRESS_B].entries()) {
      const recordList = exchange.requestRecordList.filter(
        (record) => record.sourceAddress === address && record.kind === ScriptedRequestKindEnum.OpenInterest,
      );
      const expectedTimeList = schedule.sweepList
        .filter((entry) => entry.addressIndex === addressIndex)
        .flatMap((entry) => SYMBOL_LIST.map(() => START_TIME + entry.offsetMs));

      expect(recordList.map((record) => record.requestedAt)).toEqual(expectedTimeList);
      expect(recordList.map((record) => record.symbol)).toEqual(
        expectedTimeList.map((_time, index) => SYMBOL_LIST[index % SYMBOL_LIST.length]),
      );
    }
  });

  it("logs the sweep schedule once the symbol list is loaded and puts it into the start announcement", async () => {
    await harness.app.start();

    const scheduleRecord = harness.memoryLogger.recordList.find((record) => record.msg === "Sweep schedule");

    expect(scheduleRecord).toMatchObject({
      pollMode: "sweep",
      addressCount: 2,
      symbolCount: 2,
      weightBudgetPerAddress: WEIGHT_BUDGET_PER_ADDRESS,
      sweepsPerAddress: 3,
      denseWindow: { startMs: 1600, endMs: 10_000, sharePercent: 50 },
      endGuardMs: 2000,
    });
    expect((scheduleRecord?.sweepMomentList as string[] | undefined)?.slice(0, 3)).toEqual(["1.6A", "5.8B", "10.0A"]);

    const startedText = harness.alertTextList.find((text) => text.includes("Started:")) ?? "";

    expect(startedText).toContain("poll mode sweep, address count 2, sweeps per address 3");
    expect(startedText).toContain(
      "dense window 1.6-10.0 s with 50% of sweeps, end guard 2.0 s, sweep moments 1.6A 5.8B 10.0A",
    );
  });
});
