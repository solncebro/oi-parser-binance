import { describe, expect, it } from "vitest";

import { findAddressPresence, readInterfaceAddressList } from "./addressVerifier.js";

describe("findAddressPresence", () => {
  it("reports every address as present when all are on the interfaces", () => {
    expect(
      findAddressPresence({
        sourceAddressList: ["203.0.113.10", "203.0.113.11"],
        interfaceAddressList: ["127.0.0.1", "203.0.113.11", "203.0.113.10"],
      }),
    ).toEqual({
      presentAddressList: ["203.0.113.10", "203.0.113.11"],
      missingAddressList: [],
    });
  });

  it("separates the missing address from the present one", () => {
    expect(
      findAddressPresence({
        sourceAddressList: ["203.0.113.10", "203.0.113.11"],
        interfaceAddressList: ["127.0.0.1", "203.0.113.10"],
      }),
    ).toEqual({
      presentAddressList: ["203.0.113.10"],
      missingAddressList: ["203.0.113.11"],
    });
  });

  it("reports every address as missing when none is on the interfaces", () => {
    expect(
      findAddressPresence({
        sourceAddressList: ["203.0.113.10", "203.0.113.11"],
        interfaceAddressList: ["127.0.0.1"],
      }),
    ).toEqual({
      presentAddressList: [],
      missingAddressList: ["203.0.113.10", "203.0.113.11"],
    });
  });

  it("keeps the order of the settings in both lists", () => {
    expect(
      findAddressPresence({
        sourceAddressList: ["10.0.0.3", "10.0.0.1", "10.0.0.4", "10.0.0.2"],
        interfaceAddressList: ["10.0.0.1", "10.0.0.2", "10.0.0.3"],
      }),
    ).toEqual({
      presentAddressList: ["10.0.0.3", "10.0.0.1", "10.0.0.2"],
      missingAddressList: ["10.0.0.4"],
    });
  });

  it("gives empty lists for no addresses in the settings", () => {
    expect(findAddressPresence({ sourceAddressList: [], interfaceAddressList: ["127.0.0.1"] })).toEqual({
      presentAddressList: [],
      missingAddressList: [],
    });
  });
});

describe("readInterfaceAddressList", () => {
  it("contains the loopback address of this machine", () => {
    expect(readInterfaceAddressList()).toContain("127.0.0.1");
  });
});
