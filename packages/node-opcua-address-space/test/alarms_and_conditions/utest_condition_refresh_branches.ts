import { coerceLocalizedText } from "node-opcua-data-model";
import { NodeId, sameNodeId } from "node-opcua-nodeid";
import { StatusCodes } from "node-opcua-status-code";
import { DataType } from "node-opcua-variant";
import should from "should";

import type { AddressSpace, IEventData, UAExclusiveLimitAlarmEx, UAObject, UAVariable } from "../../dist/api/index.js";
import { SessionContext } from "../../dist/api/index.js";
import type { MochaSuiteEx } from "./test_alarms_and_conditions.js";

interface ResentEvent {
    branchId: NodeId;
    eventId: string;
}

// OPC 10000-9 4.5: a ConditionRefresh re-sends the events of the trunk and of every
// ConditionBranch whose Retain is true, with their current EventIds.
export function utest_condition_refresh_branches(test: MochaSuiteEx): void {
    describe("ConditionRefresh re-sends retained ConditionBranches", () => {
        let addressSpace: AddressSpace;
        let source: UAObject;
        let counter = 0;
        const context = new SessionContext();

        before(() => {
            addressSpace = test.addressSpace;
            source = test.source;
        });

        function makeAlarm(): { alarm: UAExclusiveLimitAlarmEx; input: UAVariable } {
            const namespace = addressSpace.getOwnNamespace();
            const n = counter++;
            const input = namespace.addVariable({
                browseName: `RefreshBranchesInput${n}`,
                dataType: "Double",
                propertyOf: source
            });
            input.setValueFromSource({ dataType: DataType.Double, value: 0 });
            const alarm = namespace.instantiateExclusiveLimitAlarm("ExclusiveLimitAlarmType", {
                browseName: `RefreshBranchesAlarm${n}`,
                conditionSource: source,
                highLimit: 10,
                inputNode: input,
                lowLimit: -10
            });
            return { alarm, input };
        }

        function resend(alarm: UAExclusiveLimitAlarmEx): { count: number; events: ResentEvent[] } {
            const events: ResentEvent[] = [];
            const onEvent = (eventData: IEventData) => {
                const fields = eventData as unknown as { branchId: { value: NodeId }; eventId: { value: Buffer } };
                events.push({ branchId: fields.branchId.value, eventId: fields.eventId.value.toString("hex") });
            };
            alarm.on("event", onEvent);
            try {
                const count = (alarm as unknown as { _resend_conditionEvents(): number })._resend_conditionEvents();
                return { count, events };
            } finally {
                alarm.removeListener("event", onEvent);
            }
        }

        function setValue(input: UAVariable, value: number) {
            input.setValueFromSource({ dataType: DataType.Double, value });
        }

        it("CRB-1 re-sends a retained ConditionBranch with its current EventId", () => {
            const { alarm, input } = makeAlarm();
            setValue(input, 20); // active, unacknowledged
            setValue(input, 0); // resolved unacknowledged: the occurrence moves to a branch

            const branches = alarm.getBranches();
            branches.length.should.eql(1);
            const branch = branches[0];
            branch.getRetain().should.eql(true);

            const { count, events } = resend(alarm);
            const branchEvents = events.filter((e) => sameNodeId(e.branchId, branch.getBranchId()));
            branchEvents.length.should.eql(1);
            branchEvents[0].eventId.should.eql(branch.getEventId().toString("hex"), "a refresh keeps the EventId");
            count.should.eql(events.length);
        });

        it("CRB-2 does not re-send a ConditionBranch that is gone", async () => {
            const { alarm, input } = makeAlarm();
            setValue(input, 20);
            setValue(input, 0);
            const branch = alarm.getBranches()[0];
            const r = await alarm.acknowledge.execute(
                null,
                [
                    { dataType: DataType.ByteString, value: branch.getEventId() },
                    { dataType: DataType.LocalizedText, value: coerceLocalizedText("ack") }
                ],
                context
            );
            should(r.statusCode).eql(StatusCodes.Good);
            alarm.getBranchCount().should.eql(0);

            const { events } = resend(alarm);
            events.filter((e) => !sameNodeId(e.branchId, NodeId.nullNodeId)).length.should.eql(0);
        });

        it("CRB-3 a disabled condition re-sends no ConditionBranch", () => {
            const { alarm, input } = makeAlarm();
            setValue(input, 20);
            setValue(input, 0);
            alarm.getBranchCount().should.eql(1);
            alarm.setEnabledState(false);

            const { events } = resend(alarm);
            events.filter((e) => !sameNodeId(e.branchId, NodeId.nullNodeId)).length.should.eql(0);
        });
    });
}
