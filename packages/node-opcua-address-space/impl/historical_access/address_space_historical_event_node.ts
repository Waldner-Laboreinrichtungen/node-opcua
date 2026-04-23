/**
 * @module node-opcua-address-space
 *
 * Historical Access for Events — server-side plumbing.
 *
 * Mirrors address_space_historical_data_node.ts but for UAObject / notifier
 * nodes answering HistoryRead(ReadEventDetails) instead of HistoryRead(ReadRawModifiedDetails).
 *
 * Three layers:
 *   1. IEventHistorian (interface)    — see i_event_historian.ts
 *   2. EventHistorian (default impl)  — ring-buffer in-memory historian
 *   3. AddressSpace_installHistoricalEventNode — wires it into the address space:
 *        - Attaches `_historyRead` onto the UAObject so the server-side dispatcher
 *          in addressSpace_accessor.ts can route to us.
 *        - Subscribes to `node.on("event", ...)` so every raiseEvent flowing
 *          through this notifier is automatically pushed into the historian.
 *        - Flips EventNotifier.HistoryRead so clients know the node is history-capable.
 *        - Tracks the node on AddressSpace.historizingEventNodes for bulk ops.
 */

import {
    EventNotifierFlags,
    type IAddressSpace,
    type IEventData,
    type IEventHistorian,
    type IEventHistorianOptions,
    type UAObject
} from "node-opcua-address-space-base";
import { assert } from "node-opcua-assert";
import { NodeClass } from "node-opcua-data-model";
import { make_warningLog } from "node-opcua-debug";
import { extractEventFieldsBase, FilterContextOnAddressSpace } from "node-opcua-service-filter";
import {
    type HistoryReadDetails,
    HistoryReadResult,
    type ReadAtTimeDetails,
    ReadEventDetails,
    type ReadProcessedDetails,
    type ReadRawModifiedDetails
} from "node-opcua-service-history";
import { type CallbackT, StatusCodes } from "node-opcua-status-code";
import { HistoryEvent, HistoryEventFieldList } from "node-opcua-types";
import { SessionContext } from "../../api/session_context.js";
import { eventHistorianFactoryHolder } from "../historizer_factory.js";

const warningLog = make_warningLog("address_space_historical_event_node");

// ---------------------------------------------------------------------------
// Default In-Memory Historian
//
// Ring-buffer; stores raw IEventData snapshots. On extract, projects each
// snapshot through the client's SimpleAttributeOperand[] (selectClauses)
// using the shared extractEventFieldsBase helper.
//
// Applications that want persistent storage should supply their own
// IEventHistorian to installHistoricalEventNode({ historian }).
// ---------------------------------------------------------------------------

interface CapturedEvent {
    capturedAt: Date;
    eventData: IEventData;
}

const DEFAULT_MAX_ONLINE_EVENTS = 1000;

export class EventHistorian implements IEventHistorian {
    private readonly ring: CapturedEvent[] = [];
    private readonly capacity: number;

    constructor(options: IEventHistorianOptions = {}) {
        this.capacity = options.maxOnlineEvents ?? DEFAULT_MAX_ONLINE_EVENTS;
    }

    public async push(newEventData: IEventData): Promise<void> {
        this.ring.push({ capturedAt: new Date(), eventData: newEventData });
        // Bounded ring — drop oldest when over capacity
        while (this.ring.length > this.capacity) {
            this.ring.shift();
        }
    }

    public extractEvents(
        historyReadEventDetails: ReadEventDetails,
        maxNumberToExtract: number,
        isReversed: boolean,
        _reverseEventData: boolean,
        callback: (err: Error | null, eventData?: HistoryEventFieldList[]) => void
    ): void {
        const startTime = historyReadEventDetails.startTime ? new Date(historyReadEventDetails.startTime).getTime() : -Infinity;
        const endTime = historyReadEventDetails.endTime ? new Date(historyReadEventDetails.endTime).getTime() : Infinity;

        // Filter by time window
        let windowed = this.ring.filter((c) => {
            const t = c.capturedAt.getTime();
            return t >= startTime && t <= endTime;
        });

        if (isReversed) {
            windowed = windowed.slice().reverse();
        }

        if (maxNumberToExtract > 0 && windowed.length > maxNumberToExtract) {
            windowed = windowed.slice(0, maxNumberToExtract);
        }

        // Project each IEventData through selectClauses → HistoryEventFieldList.
        // The filter context wants a SessionContext; we use the default because
        // historyRead's incoming context is typically the Server's system session
        // and the projection is user-agnostic.
        const systemContext = SessionContext.defaultContext;
        const selectClauses = historyReadEventDetails.filter?.selectClauses ?? [];

        const events: HistoryEventFieldList[] = windowed.map((c) => {
            const ctx = new FilterContextOnAddressSpace(systemContext, c.eventData);
            const eventFields = extractEventFieldsBase(ctx, selectClauses);
            return new HistoryEventFieldList({ eventFields });
        });

        callback(null, events);
    }
}

// ---------------------------------------------------------------------------
// HistoryRead dispatcher for UAObject notifier nodes
// ---------------------------------------------------------------------------

function _historyReadForEvents(
    historian: IEventHistorian,
    historyReadDetails: HistoryReadDetails | ReadRawModifiedDetails | ReadEventDetails | ReadProcessedDetails | ReadAtTimeDetails,
    callback: CallbackT<HistoryReadResult>
): void {
    if (!(historyReadDetails instanceof ReadEventDetails)) {
        // A notifier object has event history only; value history belongs to variables.
        callback(null, new HistoryReadResult({ statusCode: StatusCodes.BadHistoryOperationUnsupported }));
        return;
    }

    const maxNumberToExtract = historyReadDetails.numValuesPerNode ?? 0;

    historian.extractEvents(
        historyReadDetails,
        maxNumberToExtract,
        /* isReversed      */ false,
        /* reverseEventData*/ false,
        (err, eventData) => {
            if (err) {
                callback(null, new HistoryReadResult({ statusCode: StatusCodes.BadInternalError }));
                return;
            }
            const historyData = new HistoryEvent({ events: eventData ?? [] });
            callback(null, new HistoryReadResult({ historyData, statusCode: StatusCodes.Good }));
        }
    );
}

// ---------------------------------------------------------------------------
// Public install function
// ---------------------------------------------------------------------------

/**
 * Install event-history support on a notifier UAObject.
 *
 * After this call:
 *   - node.historyRead(context, ReadEventDetails, ...) dispatches to the historian.
 *   - node.eventNotifier has the HistoryRead bit set.
 *   - Every event that flows through node.on("event", ...) is pushed into the historian.
 *   - The address space tracks the node in `historizingEventNodes` for bulk ops.
 */
export function AddressSpace_installHistoricalEventNode(
    this: IAddressSpace,
    node: UAObject,
    options?: IEventHistorianOptions
): void {
    assert(node.nodeClass === NodeClass.Object, "installHistoricalEventNode: node must be a UAObject");

    eventHistorianFactoryHolder.factory = eventHistorianFactoryHolder.factory || {
        create(_node: UAObject, options1: IEventHistorianOptions): IEventHistorian {
            return new EventHistorian(options1);
        }
    };

    options = options || {};

    const historian: IEventHistorian = options.historian || eventHistorianFactoryHolder.factory.create(node, options);

    node._historyRead = (_context, historyReadDetails, _indexRange, _dataEncoding, _continuationData, callback) =>
        _historyReadForEvents(historian, historyReadDetails, callback);

    // Auto-capture: every event that bubbles through this node goes into the historian.
    node.on("event", (eventData: IEventData) => {
        historian.push(eventData).catch((err) => {
            // Best-effort: historian push must not crash the event pipeline.
            warningLog(`[installHistoricalEventNode] historian.push rejected: ${err}`);
        });
    });

    // Flip EventNotifier.HistoryRead so clients browsing metadata know the node is history-capable.
    node.setEventNotifier(node.eventNotifier | EventNotifierFlags.HistoryRead);

    // OPC UA Part 11 §5.4.3 — instantiate the HistoricalEventConfigurationType child
    // ("HA Configuration") on the notifier. This is the counterpart to the
    // HistoricalDataConfiguration child that installHistoricalDataNode creates.
    // If the loaded NodeSet doesn't contain the type (very old nodesets), we
    // silently skip — the feature still works, just without the metadata.
    installHistoricalEventConfiguration(node);

    const addressSpace = node.addressSpace;
    addressSpace.historizingEventNodes = addressSpace.historizingEventNodes || new Set<UAObject>();
    addressSpace.historizingEventNodes.add(node);
}

/**
 * Attach a "HA Configuration" child of type HistoricalEventConfigurationType
 * to the notifier, per OPC UA Part 11 §5.4.3. Populates StartOfArchive /
 * StartOfOnlineArchive with "now" so clients get useful bounds. Silently
 * no-ops when the type is missing from the loaded NodeSet.
 */
function installHistoricalEventConfiguration(node: UAObject): void {
    const addressSpace = node.addressSpace;
    const configType = addressSpace.findObjectType("HistoricalEventConfigurationType");
    if (!configType) {
        return;
    }

    const optionals = ["EventTypes", "StartOfArchive", "StartOfOnlineArchive", "SortByEventFields"];
    const haConfig = configType.instantiate({
        browseName: { name: "HA Configuration", namespaceIndex: 0 },
        optionals
    });

    node.addReference({
        isForward: true,
        nodeId: haConfig.nodeId,
        referenceType: "HasHistoricalConfiguration"
    });

    const now = new Date();
    const startOfArchive = haConfig.getPropertyByName("StartOfArchive");
    startOfArchive?.setValueFromSource({ dataType: "DateTime", value: now });

    const startOfOnlineArchive = haConfig.getPropertyByName("StartOfOnlineArchive");
    startOfOnlineArchive?.setValueFromSource({ dataType: "DateTime", value: now });
}
