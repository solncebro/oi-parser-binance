interface FindAddressPresenceArgs {
  sourceAddressList: string[];
  interfaceAddressList: string[];
}

interface AddressPresence {
  presentAddressList: string[];
  missingAddressList: string[];
}

export type { AddressPresence, FindAddressPresenceArgs };
