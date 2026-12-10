import { coerceLocalizedText } from "node-opcua-data-model";
import { NodeId, sameNodeId } from "node-opcua-nodeid";
import { StatusCodes } from "node-opcua-status-code";
import { DataType } from "node-opcua-variant";
import should from "should";

import type { AddressSpace, IEventData, UAExclusiveLimitAlarmEx, UAObject } from "../../dist/api/index.js";
import { SessionContext } from "../../dist/api/index.js";
import type { MochaSuiteEx } from "./test_alarms_and_conditions.js";

interface RaisedEvent {
    trunk: boolean;
    retain: boolean;
    active: boolean;
    acked: boolean;
    confirmed: boolean | undefined;
}

// OPC 10000-9 5.7.2: when an alarm becomes active again while the previous occurrence is
// acknowledged but not yet confirmed, the previous state moves to a ConditionBranch, so that
// it can still be confirmed and the two occurrences stay apart.
export function utest_reactivation_pending_confirm(test: MochaSuiteEx): void {
    describe("Re-activation while a confirm is pending (OPC 10000-9 5.7.2)", () => {
        let addressSpace: AddressSpace;
        let source: UAObject;
        let counter = 0;
        const context = new SessionContext();

        before(() => {
            addressSpace = test.addressSpace;
            source = test.source;
        });

        function makeAlarm(options: { withConfirm: boolean; supportsBranches?: boolean }) {
            const namespace = addressSpace.getOwnNamespace();
            const n = counter++;
            const input = namespace.addVariable({ browseName: `ReactivationInput${n}`, dataType: "Double", propertyOf: source });
            input.setValueFromSource({ dataType: DataType.Double, value: 0 });
            const alarm = namespace.instantiateExclusiveLimitAlarm("ExclusiveLimitAlarmType", {
                browseName: `ReactivationAlarm${n}`,
                conditionSource: source,
                highHighLimit: 100,
                highLimit: 10,
                inputNode: input,
                lowLimit: -10,
                optionals: options.withConfirm ? ["ConfirmedState", "Confirm"] : [],
                supportsBranches: options.supportsBranches
            });
            const events: RaisedEvent[] = [];
            alarm.on("event", (eventData: IEventData) => {
                const f = eventData as unknown as {
                    branchId?: { value: NodeId };
                    retain: { value: boolean };
                    "activeState.id": { value: boolean };
                    "ackedState.id": { value: boolean };
                    "confirmedState.id"?: { value: boolean };
                };
                if (!f.branchId) {
                    return; // an audit event
                }
                events.push({
                    trunk: sameNodeId(f.branchId.value, NodeId.nullNodeId),
                    retain: f.retain.value,
                    active: f["activeState.id"].value,
                    acked: f["ackedState.id"].value,
                    confirmed: f["confirmedState.id"]?.value
                });
            });
            const set = (value: number) => input.setValueFromSource({ dataType: DataType.Double, value });
            return { alarm, events, set };
        }

        function methodArgs(eventId: Buffer, comment: string) {
            return [
                { dataType: DataType.ByteString, value: eventId },
                { dataType: DataType.LocalizedText, value: coerceLocalizedText(comment) }
            ];
        }
        async function acknowledge(alarm: UAExclusiveLimitAlarmEx, eventId: Buffer) {
            const r = await alarm.acknowledge.execute(null, methodArgs(eventId, "ack"), context);
            should(r.statusCode).eql(StatusCodes.Good);
        }
        async function confirm(alarm: UAExclusiveLimitAlarmEx, eventId: Buffer) {
            const r = await alarm.confirm!.execute(null, methodArgs(eventId, "confirm"), context);
            should(r.statusCode).eql(StatusCodes.Good);
        }

        it("RP-1 active, acknowledged, resolved, active again: the previous occurrence moves to a branch", async () => {
            const { alarm, events, set } = makeAlarm({ withConfirm: true });
            set(20);
            await acknowledge(alarm, alarm.currentBranch().getEventId());
            set(0);
            alarm.getBranchCount().should.eql(0);

            events.length = 0;
            set(20);
            alarm.getBranchCount().should.eql(1);
            events.length.should.eql(2);
            // first the initial event of the branch: the previous occurrence, waiting for its confirm
            should(events[0]).eql({ trunk: false, retain: true, active: false, acked: true, confirmed: false });
            // then the new occurrence on the trunk
            should(events[1]).containEql({ trunk: true, retain: true, active: true, acked: false });

            // the previous occurrence can still be confirmed
            const branch = alarm.getBranches()[0];
            await confirm(alarm, branch.getEventId());
            alarm.getBranchCount().should.eql(0);
            alarm.currentBranch().getActiveState().should.eql(true);
            alarm.currentBranch().getRetain().should.eql(true);
        });

        it("RP-2 a change of the limit state while active creates no branch", async () => {
            const { alarm, set } = makeAlarm({ withConfirm: true });
            set(20);
            await acknowledge(alarm, alarm.currentBranch().getEventId());
            set(200);
            alarm.getBranchCount().should.eql(0);
        });

        it("RP-3 without ConfirmedState a re-activation creates no branch", async () => {
            const { alarm, set } = makeAlarm({ withConfirm: false });
            set(20);
            await acknowledge(alarm, alarm.currentBranch().getEventId());
            set(0);
            set(20);
            alarm.getBranchCount().should.eql(0);
        });

        it("RP-4 an alarm without branches creates no branch", async () => {
            const { alarm, set } = makeAlarm({ withConfirm: true, supportsBranches: false });
            set(20);
            await acknowledge(alarm, alarm.currentBranch().getEventId());
            set(0);
            set(20);
            alarm.getBranchCount().should.eql(0);
        });
    });
}
