import { coerceLocalizedText } from "node-opcua-data-model";
import { NodeId, sameNodeId } from "node-opcua-nodeid";
import { StatusCodes } from "node-opcua-status-code";
import { DataType } from "node-opcua-variant";
import should from "should";

import type { AddressSpace, IEventData, UAExclusiveLimitAlarmEx, UAObject, UAVariable } from "../../dist/api/index.js";
import { ConditionInfo, SessionContext } from "../../dist/api/index.js";
import type { MochaSuiteEx } from "./test_alarms_and_conditions.js";

interface RaisedEvent {
    trunk: boolean;
    branchId: NodeId;
    retain: boolean;
    active: boolean;
    acked: boolean;
}

// OPC 10000-9 5.5.2: Retain of the trunk is true while the alarm is active, waits for an
// acknowledge or a confirm, or has a ConditionBranch that is still retained.
// Annex B.1.3: once the last retained branch is gone, the trunk raises a final event with Retain false.
export function utest_trunk_retain(test: MochaSuiteEx): void {
    describe("Retain of the trunk (OPC 10000-9 5.5.2, Annex B.1.3)", () => {
        let addressSpace: AddressSpace;
        let source: UAObject;
        let counter = 0;
        const context = new SessionContext();

        before(() => {
            addressSpace = test.addressSpace;
            source = test.source;
        });

        function makeAlarm(withConfirm: boolean) {
            const namespace = addressSpace.getOwnNamespace();
            const n = counter++;
            const input = namespace.addVariable({ browseName: `TrunkRetainInput${n}`, dataType: "Double", propertyOf: source });
            input.setValueFromSource({ dataType: DataType.Double, value: 0 });
            const alarm = namespace.instantiateExclusiveLimitAlarm("ExclusiveLimitAlarmType", {
                browseName: `TrunkRetainAlarm${n}`,
                conditionSource: source,
                highLimit: 10,
                inputNode: input,
                lowLimit: -10,
                optionals: withConfirm ? ["ConfirmedState", "Confirm"] : []
            });
            const events: RaisedEvent[] = [];
            alarm.on("event", (eventData: IEventData) => {
                const f = eventData as unknown as {
                    branchId?: { value: NodeId };
                    retain: { value: boolean };
                    "activeState.id": { value: boolean };
                    "ackedState.id": { value: boolean };
                };
                if (!f.branchId) {
                    return; // an audit event
                }
                events.push({
                    trunk: sameNodeId(f.branchId.value, NodeId.nullNodeId),
                    branchId: f.branchId.value,
                    retain: f.retain.value,
                    active: f["activeState.id"].value,
                    acked: f["ackedState.id"].value
                });
            });
            const set = (value: number) => input.setValueFromSource({ dataType: DataType.Double, value });
            return { alarm, events, set, input };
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
        const last = (events: RaisedEvent[]) => events[events.length - 1];

        it("TR-1 without Confirm: active, acknowledged, resolved: the resolve event has Retain false", async () => {
            const { alarm, events, set } = makeAlarm(false);
            set(20);
            should(last(events)).containEql({ trunk: true, active: true, retain: true });
            await acknowledge(alarm, alarm.currentBranch().getEventId());
            should(last(events)).containEql({ trunk: true, active: true, acked: true, retain: true });
            set(0);
            should(last(events)).containEql({ trunk: true, active: false, retain: false });
            alarm.getBranchCount().should.eql(0);
        });

        it("TR-2 without Confirm: resolved unacknowledged: the trunk stays retained until the branch is acknowledged", async () => {
            const { alarm, events, set } = makeAlarm(false);
            set(20);
            set(0);
            alarm.getBranchCount().should.eql(1);
            const branch = alarm.getBranches()[0];
            should(last(events)).containEql({ trunk: true, active: false, acked: true, retain: true });

            events.length = 0;
            await acknowledge(alarm, branch.getEventId());
            alarm.getBranchCount().should.eql(0);
            // the branch event, then the final trunk event (Annex B.1.3)
            events.length.should.eql(2);
            should(events[0]).containEql({ trunk: false, retain: false });
            should(events[1]).containEql({ trunk: true, retain: false });
            alarm.currentBranch().getRetain().should.eql(false);
        });

        it("TR-3 with Confirm: active, acknowledged, resolved: retained until confirmed", async () => {
            const { alarm, events, set } = makeAlarm(true);
            set(20);
            await acknowledge(alarm, alarm.currentBranch().getEventId());
            set(0);
            should(last(events)).containEql({ trunk: true, active: false, acked: true, retain: true });
            await confirm(alarm, alarm.currentBranch().getEventId());
            should(last(events)).containEql({ trunk: true, retain: false });
        });

        it("TR-4 with Confirm: the trunk raises its final event when the branch is confirmed, not before", async () => {
            const { alarm, events, set } = makeAlarm(true);
            set(20);
            set(0);
            const branch = alarm.getBranches()[0];

            events.length = 0;
            await acknowledge(alarm, branch.getEventId());
            alarm.getBranchCount().should.eql(1, "the branch waits for the confirm");
            events.filter((e) => e.trunk).length.should.eql(0);
            alarm.currentBranch().getRetain().should.eql(true);

            events.length = 0;
            await confirm(alarm, branch.getEventId());
            alarm.getBranchCount().should.eql(0);
            should(last(events)).containEql({ trunk: true, retain: false });
            alarm.currentBranch().getRetain().should.eql(false);
        });

        it("TR-5 a new activation while a branch is retained: the trunk event has Retain true", () => {
            const { alarm, events, set } = makeAlarm(false);
            set(20);
            set(0);
            set(20);
            should(last(events)).containEql({ trunk: true, active: true, retain: true });
            alarm.getBranchCount().should.eql(1);
        });

        it("TR-6 a retain given by calculateConditionInfo replaces the computed one", async () => {
            const { alarm, events, set } = makeAlarm(false);
            alarm.calculateConditionInfo = (stateData, isActive) =>
                new ConditionInfo({
                    message: stateData ? `state ${stateData}` : "normal",
                    quality: StatusCodes.Good,
                    severity: isActive ? 500 : 0,
                    retain: true
                });
            set(20);
            await acknowledge(alarm, alarm.currentBranch().getEventId());
            set(0);
            should(last(events)).containEql({ trunk: true, active: false, retain: true });
        });
    });
}
