import os from "node:os";

import type { AddressPresence, FindAddressPresenceArgs } from "./addressVerifier.types.js";

function findAddressPresence(args: FindAddressPresenceArgs): AddressPresence {
  const interfaceAddressSet = new Set(args.interfaceAddressList);

  return {
    presentAddressList: args.sourceAddressList.filter((address) => interfaceAddressSet.has(address)),
    missingAddressList: args.sourceAddressList.filter((address) => !interfaceAddressSet.has(address)),
  };
}

function readInterfaceAddressList(): string[] {
  const addressList: string[] = [];

  for (const interfaceInfoList of Object.values(os.networkInterfaces())) {
    for (const interfaceInfo of interfaceInfoList ?? []) {
      if (interfaceInfo.family === "IPv4") {
        addressList.push(interfaceInfo.address);
      }
    }
  }

  return addressList;
}

export { findAddressPresence, readInterfaceAddressList };
