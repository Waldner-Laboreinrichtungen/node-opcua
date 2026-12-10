import { DataType } from "node-opcua-variant";
import should from "should";
import sinon from "sinon";

import type { AddressSpace, UAObject, UAVariable, UAVariableT } from "../../dist/api/index.js";
import type { MochaSuiteEx } from "./test_alarms_and_conditions.js";

// OPC 10000-9, AlarmConditionType: OnDelay and OffDelay (milliseconds)
// - OnDelay: the input stays in an alarm range for this time before the alarm becomes active
// - OffDelay: the input stays out of all alarm ranges for this time before the alarm becomes inactive
// An input that goes back before the delay ends raises no event.
export function utest_limit_alarm_delay(test: MochaSuiteEx): void {
    describe("Limit Alarms with OnDelay and OffDelay", () => {
        let addressSpace: AddressSpace;
        let source: UAObject;
        let variableWithAlarm: UAVariable;
        let clock: sinon.SinonFakeTimers;

        before(() => {
            addressSpace = test.addressSpace;
            source = test.source;
            variableWithAlarm = test.variableWithAlarm;
        });
        beforeEach(() => {
            setVariableValue(0);
            clock = sinon.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        });
        afterEach(() => {
            clock.restore();
        });

        function setVariableValue(value: number) {
            variableWithAlarm.setValueFromSource({ dataType: DataType.Double, value });
        }

        function makeExclusiveAlarm(browseName: string, delays: { onDelay?: number; offDelay?: number }) {
            return addressSpace.getOwnNamespace().instantiateExclusiveLimitAlarm("ExclusiveLimitAlarmType", {
                browseName,
                conditionSource: source,
                highHighLimit: 100.0,
                highLimit: 10.0,
                inputNode: variableWithAlarm,
                lowLimit: -10.0,
                ...delays
            });
        }

        it("LAD1 - exposes OnDelay and OffDelay as properties only when they are given", () => {
            const withDelays = makeExclusiveAlarm("LAD1_withDelays", { onDelay: 1000, offDelay: 2000 });
            const withoutDelays = makeExclusiveAlarm("LAD1_withoutDelays", {});
            try {
                should.exist(withDelays.onDelay);
                should.exist(withDelays.offDelay);
                should(withDelays.onDelay?.readValue().value.value).eql(1000);
                should(withDelays.offDelay?.readValue().value.value).eql(2000);
                should.not.exist(withoutDelays.onDelay);
                should.not.exist(withoutDelays.offDelay);
            } finally {
                addressSpace.deleteNode(withDelays);
                addressSpace.deleteNode(withoutDelays);
            }
        });

        it("LAD2 - OnDelay: the alarm becomes active when the input stays in the alarm range for the delay", () => {
            const alarm = makeExclusiveAlarm("LAD2", { onDelay: 1000 });
            const spyOnEvent = sinon.spy();
            alarm.on("event", spyOnEvent);
            try {
                setVariableValue(20);
                alarm.activeState.getValue().should.eql(false);
                should(alarm.limitState.getCurrentState()).eql(null);

                clock.tick(999);
                alarm.activeState.getValue().should.eql(false);
                spyOnEvent.callCount.should.eql(0);

                clock.tick(1);
                alarm.activeState.getValue().should.eql(true);
                should(alarm.limitState.getCurrentState()).eql("High");
                spyOnEvent.callCount.should.eql(1);
            } finally {
                addressSpace.deleteNode(alarm);
            }
        });

        it("LAD3 - OnDelay: an input that goes back before the delay ends raises no event", () => {
            const alarm = makeExclusiveAlarm("LAD3", { onDelay: 1000 });
            const spyOnEvent = sinon.spy();
            alarm.on("event", spyOnEvent);
            try {
                setVariableValue(20);
                clock.tick(500);
                setVariableValue(5);
                clock.tick(2000);
                alarm.activeState.getValue().should.eql(false);
                spyOnEvent.callCount.should.eql(0);
            } finally {
                addressSpace.deleteNode(alarm);
            }
        });

        it("LAD4 - OnDelay: the delay starts again when the input goes back and returns", () => {
            const alarm = makeExclusiveAlarm("LAD4", { onDelay: 1000 });
            try {
                setVariableValue(20);
                clock.tick(600);
                setVariableValue(5);
                clock.tick(100);
                setVariableValue(20);
                clock.tick(600);
                alarm.activeState.getValue().should.eql(false, "the first delay must not apply");
                clock.tick(400);
                alarm.activeState.getValue().should.eql(true);
            } finally {
                addressSpace.deleteNode(alarm);
            }
        });

        it("LAD5 - OnDelay: the alarm takes the limit state of the input when the delay ends", () => {
            const alarm = makeExclusiveAlarm("LAD5", { onDelay: 1000 });
            try {
                setVariableValue(20);
                clock.tick(500);
                setVariableValue(200);
                clock.tick(500);
                alarm.activeState.getValue().should.eql(true);
                should(alarm.limitState.getCurrentState()).eql("HighHigh");
            } finally {
                addressSpace.deleteNode(alarm);
            }
        });

        it("LAD6 - OffDelay: the alarm becomes inactive when the input stays out of the alarm ranges for the delay", () => {
            const alarm = makeExclusiveAlarm("LAD6", { offDelay: 1000 });
            const spyOnEvent = sinon.spy();
            alarm.on("event", spyOnEvent);
            try {
                setVariableValue(20);
                alarm.activeState.getValue().should.eql(true, "no OnDelay: active at once");
                spyOnEvent.callCount.should.eql(1);

                setVariableValue(5);
                alarm.activeState.getValue().should.eql(true);
                should(alarm.limitState.getCurrentState()).eql("High");
                clock.tick(999);
                alarm.activeState.getValue().should.eql(true);

                clock.tick(1);
                alarm.activeState.getValue().should.eql(false);
                should(alarm.limitState.getCurrentState()).eql(null);
            } finally {
                addressSpace.deleteNode(alarm);
            }
        });

        it("LAD7 - OffDelay: an input that goes back into the alarm range before the delay ends keeps the alarm active", () => {
            const alarm = makeExclusiveAlarm("LAD7", { offDelay: 1000 });
            const spyOnEvent = sinon.spy();
            try {
                setVariableValue(20);
                alarm.on("event", spyOnEvent);
                setVariableValue(5);
                clock.tick(500);
                setVariableValue(20);
                clock.tick(2000);
                alarm.activeState.getValue().should.eql(true);
                spyOnEvent.callCount.should.eql(0);
            } finally {
                addressSpace.deleteNode(alarm);
            }
        });

        it("LAD8 - a change between alarm ranges is applied at once", () => {
            const alarm = makeExclusiveAlarm("LAD8", { onDelay: 1000, offDelay: 1000 });
            try {
                setVariableValue(20);
                clock.tick(1000);
                should(alarm.limitState.getCurrentState()).eql("High");
                setVariableValue(200);
                should(alarm.limitState.getCurrentState()).eql("HighHigh");
            } finally {
                addressSpace.deleteNode(alarm);
            }
        });

        it("LAD9 - a write to OnDelay takes effect at the next change", () => {
            const alarm = makeExclusiveAlarm("LAD9", { onDelay: 1000 });
            try {
                alarm.onDelay?.setValueFromSource({ dataType: DataType.Double, value: 3000 });
                setVariableValue(20);
                clock.tick(1000);
                alarm.activeState.getValue().should.eql(false);
                clock.tick(2000);
                alarm.activeState.getValue().should.eql(true);
            } finally {
                addressSpace.deleteNode(alarm);
            }
        });

        it("LAD10 - a disabled alarm does not apply a pending delay", () => {
            const alarm = makeExclusiveAlarm("LAD10", { onDelay: 1000 });
            try {
                setVariableValue(20);
                alarm.setEnabledState(false);
                clock.tick(1000);
                alarm.activeState.getValue().should.eql(false);
            } finally {
                addressSpace.deleteNode(alarm);
            }
        });

        it("LAD11 - a deleted alarm leaves no pending timer", () => {
            const alarm = makeExclusiveAlarm("LAD11", { onDelay: 1000 });
            setVariableValue(20);
            clock.countTimers().should.eql(1);
            addressSpace.deleteNode(alarm);
            clock.countTimers().should.eql(0);
        });

        it("LAD12 - NonExclusiveLimitAlarm: OnDelay and OffDelay", () => {
            const alarm = addressSpace.getOwnNamespace().instantiateNonExclusiveLimitAlarm("NonExclusiveLimitAlarmType", {
                browseName: "LAD12",
                conditionSource: source,
                highLimit: 10.0,
                inputNode: variableWithAlarm,
                lowLimit: -10.0,
                onDelay: 1000,
                offDelay: 500
            });
            try {
                setVariableValue(20);
                alarm.activeState.getValue().should.eql(false);
                should(alarm.highState?.getValue()).eql(false);
                clock.tick(1000);
                alarm.activeState.getValue().should.eql(true);
                should(alarm.highState?.getValue()).eql(true);

                setVariableValue(0);
                alarm.activeState.getValue().should.eql(true);
                clock.tick(500);
                alarm.activeState.getValue().should.eql(false);
                should(alarm.highState?.getValue()).eql(false);
            } finally {
                addressSpace.deleteNode(alarm);
            }
        });

        it("LAD13 - ExclusiveDeviationAlarm: the delays follow the deviation from the setpoint, not the input value", () => {
            // own variables: a deleted deviation alarm keeps its listener on the setpoint node
            const namespace = addressSpace.getOwnNamespace();
            const input = namespace.addVariable({ browseName: "LAD13_Input", dataType: "Double", propertyOf: source });
            const setpoint = namespace.addVariable({
                browseName: "LAD13_Setpoint",
                dataType: "Double",
                propertyOf: source
            }) as UAVariableT<number, DataType.Double>;
            input.setValueFromSource({ dataType: DataType.Double, value: 50 });
            setpoint.setValueFromSource({ dataType: DataType.Double, value: 50 });
            const alarm = namespace.instantiateExclusiveDeviationAlarm({
                browseName: "LAD13",
                conditionSource: source,
                highLimit: 10.0,
                inputNode: input,
                lowLimit: -10.0,
                setpointNode: setpoint,
                onDelay: 1000,
                offDelay: 1000
            });
            try {
                // deviation 15: alarm range, after the OnDelay
                input.setValueFromSource({ dataType: DataType.Double, value: 65 });
                alarm.activeState.getValue().should.eql(false);
                clock.tick(1000);
                alarm.activeState.getValue().should.eql(true);

                // deviation 5: normal range, although the input value is above the high limit
                input.setValueFromSource({ dataType: DataType.Double, value: 55 });
                alarm.activeState.getValue().should.eql(true, "the OffDelay applies");
                clock.tick(1000);
                alarm.activeState.getValue().should.eql(false);
            } finally {
                addressSpace.deleteNode(alarm);
                addressSpace.deleteNode(input);
                addressSpace.deleteNode(setpoint);
            }
        });
    });
}
