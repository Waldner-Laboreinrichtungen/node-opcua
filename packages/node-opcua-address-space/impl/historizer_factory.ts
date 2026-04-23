/**
 * @module node-opcua-address-space
 */
import type { IEventHistorian, IEventHistorianOptions, UAObject } from "node-opcua-address-space-base";
import type { IHistorizerFactory } from "../api/address_space_ts.js";

/**
 * Where the historian factory actually lives.
 *
 * `AddressSpace.historizerFactory` is the public name for it, and reads and writes there
 * land here. It is held in a module of its own rather than as a static on AddressSpaceImpl
 * because the historical-access code both installs the default and reads it back: reaching
 * for the class would mean importing AddressSpaceImpl from a module AddressSpaceImpl itself
 * imports, and a cycle to hold one mutable field is not a trade worth making.
 *
 * @internal
 */
export const historizerFactoryHolder: { factory?: IHistorizerFactory } = {};

/**
 * Creates the IEventHistorian of a notifier node when `installHistoricalEventNode` gets no
 * historian of its own.
 */
export interface IEventHistorianFactory {
    create(node: UAObject, options: IEventHistorianOptions): IEventHistorian;
}

/**
 * Where the event historian factory lives: `AddressSpace.eventHistorianFactory` reads and
 * writes it here, for the same reason as `historizerFactoryHolder`.
 *
 * @internal
 */
export const eventHistorianFactoryHolder: { factory?: IEventHistorianFactory } = {};
