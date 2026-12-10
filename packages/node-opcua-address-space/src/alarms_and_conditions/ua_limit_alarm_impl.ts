/* eslint-disable max-statements */
/**
 * @module node-opcua-address-space.AlarmsAndConditions
 */
import { UAEventType, UAVariable } from "node-opcua-address-space-base";
import { assert } from "node-opcua-assert";
import { NodeClass } from "node-opcua-data-model";
import { DataValue } from "node-opcua-data-value";
import { make_warningLog } from "node-opcua-debug";
import { NodeId } from "node-opcua-nodeid";
import { StatusCode, StatusCodes } from "node-opcua-status-code";
import { DataType, VariantOptions } from "node-opcua-variant";
import { UAShelvedStateMachineEx } from "../../source/interfaces/state_machine/ua_shelved_state_machine_ex";
import { InstantiateLimitAlarmOptions } from "../../source/interfaces/alarms_and_conditions/instantiate_limit_alarm_options";
import { UALimitAlarmEx } from "../../source/interfaces/alarms_and_conditions/ua_limit_alarm_ex";
import { NamespacePrivate } from "../namespace_private";
import { UAAlarmConditionImpl } from "./ua_alarm_condition_impl";

const warningLog = make_warningLog("AlarmsAndConditions");

export declare interface UALimitAlarmImpl extends UALimitAlarmEx, UAAlarmConditionImpl {
    on(eventName: string, eventHandler: any): this;
    once(eventName: string, eventHandler: any): this;
}

const uaLimitAlarmInputSupportedDataType: DataType[] = [
    DataType.Double,
    DataType.Float,
    DataType.Byte,
    DataType.SByte,
    DataType.Int16,
    DataType.Int32,
    DataType.UInt16,
    DataType.UInt32
];

export interface UALimitAlarmImpl extends UALimitAlarmEx {
    shelvingState?: UAShelvedStateMachineEx;
}
export class UALimitAlarmImpl extends UAAlarmConditionImpl implements UALimitAlarmEx {
    /**
     * Pending OnDelay/OffDelay timer. At most one is active per instance: a
     * transition in the opposite direction cancels the previous one (the
     * input recovered before the delay elapsed, so the event must NOT fire).
     */
    private _hysteresisTimer: ReturnType<typeof setTimeout> | null = null;
    private _hysteresisPendingActive: boolean | undefined = undefined;
    private _hysteresisPendingValue: number | undefined = undefined;

    /**
     */
    public static instantiate(
        namespace: NamespacePrivate,
        limitAlarmTypeId: UAEventType | NodeId | string,
        options: InstantiateLimitAlarmOptions,
        data?: Record<string, VariantOptions>
    ): UALimitAlarmImpl {
        const addressSpace = namespace.addressSpace;

        // must provide a inputNode
        // xx assert(Object.prototype.hasOwnProperty.call(options,"conditionOf")); // must provide a conditionOf
        assert(
            Object.prototype.hasOwnProperty.call(options, "inputNode"),
            "UALimitAlarm.instantiate: options must provide the inputNode"
        );

        options.optionals = options.optionals || [];
        let count = 0;
        if (Object.prototype.hasOwnProperty.call(options, "highHighLimit")) {
            options.optionals.push("HighHighLimit");
            options.optionals.push("HighHighState");
            count++;
        }
        if (Object.prototype.hasOwnProperty.call(options, "highLimit")) {
            options.optionals.push("HighLimit");
            options.optionals.push("HighState");
            count++;
        }
        if (Object.prototype.hasOwnProperty.call(options, "lowLimit")) {
            options.optionals.push("LowLimit");
            options.optionals.push("LowState");
            count++;
        }
        if (Object.prototype.hasOwnProperty.call(options, "lowLowLimit")) {
            options.optionals.push("LowLowLimit");
            options.optionals.push("LowLowState");
            count++;
        }

        // OnDelay/OffDelay are AlarmConditionType properties (Part 9). They
        // are optional in the spec; we instantiate them only when the caller
        // provides a value. The property is exposed on the resulting alarm
        // node, AND the value is honoured by _handleInputWithHysteresis().
        if (options.onDelay !== undefined && options.onDelay > 0) {
            options.optionals.push("OnDelay");
        }
        if (options.offDelay !== undefined && options.offDelay > 0) {
            options.optionals.push("OffDelay");
        }

        // xx assert(options.optionals,"must provide an optionals");
        const alarmNode = UAAlarmConditionImpl.instantiate(namespace, limitAlarmTypeId, options, data) as UALimitAlarmImpl;
        Object.setPrototypeOf(alarmNode, UALimitAlarmImpl.prototype);

        assert(alarmNode.conditionOfNode() !== null);

        const inputNode = addressSpace._coerceNode(options.inputNode) as UAVariable;
        if (!inputNode) {
            throw new Error("Expecting a valid input node");
        }
        assert(inputNode.nodeClass === NodeClass.Variable);

        // ----------------------- Install Limit Alarm specifics
        // from spec 1.03:
        // Four optional limits are defined that configure the states of the derived limit Alarm Types.
        // These Properties shall be set for any Alarm limits that are exposed by the derived limit Alarm
        // Types. These Properties are listed as optional but at least one is required. For cases where
        // an underlying system cannot provide the actual value of a limit, the limit Property shall still be
        // provided, but will have its AccessLevel set to not readable. It is assumed that the limits are
        // described using the same Engineering Unit that is assigned to the variable that is the source
        // of the alarm. For Rate of change limit alarms, it is assumed this rate is units per second
        // unless otherwise specified.
        if (count === 0) {
            throw new Error("at least one limit is required");
        }

        const dataType = addressSpace.findCorrespondingBasicDataType(options.inputNode.dataType);

        if (-1 === uaLimitAlarmInputSupportedDataType.indexOf(dataType)) {
            const message = `UALimitAlarm.instantiate: inputNode must be of type ${uaLimitAlarmInputSupportedDataType
                .map((a) => DataType[a])
                .join("|")}, got ${DataType[dataType]}`;
            warningLog(message);
            throw new Error(message);
        }

        if (Object.prototype.hasOwnProperty.call(options, "highHighLimit") && options.highHighLimit !== undefined) {
            alarmNode.setHighHighLimit(options.highHighLimit!);
        }
        if (Object.prototype.hasOwnProperty.call(options, "highLimit")) {
            alarmNode.setHighLimit(options.highLimit);
        }
        if (Object.prototype.hasOwnProperty.call(options, "lowLimit")) {
            alarmNode.setLowLimit(options.lowLimit);
        }
        if (Object.prototype.hasOwnProperty.call(options, "lowLowLimit") && options.lowLowLimit != undefined) {
            alarmNode.setLowLowLimit(options.lowLowLimit);
        }

        // Persist OnDelay/OffDelay values into their Properties (in ms,
        // matching OPC UA Duration semantics — Part 6 §5.1.2). Reading the
        // property at runtime is what _handleInputWithHysteresis() uses, so
        // a later setValueFromSource() can change the timing without
        // reinstantiating the alarm.
        if (options.onDelay !== undefined && options.onDelay > 0) {
            const onDelayProp = alarmNode.getPropertyByName("OnDelay") as UAVariable | undefined;
            onDelayProp?.setValueFromSource({ dataType: DataType.Double, value: options.onDelay });
        }
        if (options.offDelay !== undefined && options.offDelay > 0) {
            const offDelayProp = alarmNode.getPropertyByName("OffDelay") as UAVariable | undefined;
            offDelayProp?.setValueFromSource({ dataType: DataType.Double, value: options.offDelay });
        }

        /*
         * The InputNode Property provides the NodeId of the Variable the Value of which is used as
         * primary input in the calculation of the Alarm state. If this Variable is not in the AddressSpace,
         * a Null NodeId shall be provided. In some systems, an Alarm may be calculated based on
         * multiple Variables Values; it is up to the system to determine which Variable’s NodeId is used.
         */
        assert(alarmNode.inputNode.nodeClass === NodeClass.Variable);
        alarmNode.inputNode.setValueFromSource({ dataType: "NodeId", value: inputNode.nodeId });

        // install inputNode monitoring for change
        alarmNode.installInputNodeMonitoring(options.inputNode);
        alarmNode._watchLimits();

        return alarmNode;
    }

    /**
     */
    public getHighHighLimit(): number {
        if (!this.highHighLimit) {
            throw new Error("Alarm do not expose highHighLimit");
        }
        return this.highHighLimit.readValue().value.value;
    }

    /**
     */
    public getHighLimit(): number {
        if (!this.highLimit) {
            throw new Error("Alarm do not expose highLimit");
        }
        return this.highLimit.readValue().value.value;
    }

    /**
     */
    public getLowLimit(): number {
        if (!this.lowLimit) {
            throw new Error("Alarm do not expose lowLimit");
        }
        return this.lowLimit.readValue().value.value;
    }

    /**
     */
    public getLowLowLimit(): number {
        if (!this.lowLowLimit) {
            throw new Error("Alarm do not expose lowLowLimit");
        }
        return this.lowLowLimit.readValue().value.value;
    }

    /**
     */
    public setHighHighLimit(value: number): void {
        if (!this.highHighLimit) {
            throw new Error("LimitAlarm instance must expose the optional HighHighLimit property");
        }
        this.highHighLimit.setValueFromSource({ dataType: DataType.Double, value });
    }

    /**
     */
    public setHighLimit(value: number): void {
        if (!this.highLimit) {
            throw new Error("LimitAlarm instance must expose the optional HighLimit property");
        }
        this.highLimit.setValueFromSource({ dataType: DataType.Double, value });
    }

    /**
     */
    public setLowLimit(value: number): void {
        if (!this.lowLimit) {
            throw new Error("LimitAlarm instance must expose the optional LowLimit property");
        }
        this.lowLimit.setValueFromSource({ dataType: DataType.Double, value });
    }

    /**
     */
    public setLowLowLimit(value: number): void {
        if (!this.lowLowLimit) {
            throw new Error("LimitAlarm instance must expose the optional LowLowLimit property");
        }
        this.lowLowLimit.setValueFromSource({ dataType: DataType.Double, value });
    }

    protected _onInputDataValueChange(dataValue: DataValue): void {
        assert(dataValue instanceof DataValue);

        if (
            dataValue.statusCode.equals(StatusCodes.BadWaitingForInitialData) &&
            dataValue.statusCode.equals(StatusCodes.UncertainInitialValue)
        ) {
            // we are not ready yet to use the input node value
            return;
        }
        if (dataValue.statusCode.isNotGood()) {
            // what shall we do ?
            this._signalNewCondition(null);
            return;
        }
        if (dataValue.value.dataType === DataType.Null) {
            // what shall we do ?
            this._signalNewCondition(null);
            return;
        }
        const value = dataValue.value.value;
        this._handleInputWithHysteresis(value);
    }

    protected _setStateBasedOnInputValue(value: number): void {
        throw new Error("_setStateBasedOnInputValue must be overriden");
    }

    /**
     * Per OPC UA Part 9 §5.8.6/5.8.7: OnDelay/OffDelay specify how long the
     * input must remain in the new state before the alarm transitions. A
     * brief glitch back to the previous state during the delay window
     * cancels the transition.
     *
     * Implementation strategy:
     *   - Calls the subclass's `_setStateBasedOnInputValue` only after the
     *     delay elapses (via setTimeout). Polymorphism dispatches to the
     *     concrete Exclusive/NonExclusive/Level subclass — DRY across all
     *     four limit-alarm flavours.
     *   - State changes within the same active-zone (e.g. High → HighHigh)
     *     pass through immediately — the spec only delays the
     *     active↔inactive boundary, not state-within-active transitions.
     *   - Delay = 0 (or property absent) → behave exactly as before this
     *     patch existed. Backwards-compatible no-op.
     *   - Reverse-direction transition during a pending timer → cancel,
     *     no event raised.
     *   - Same-direction sample during a pending timer → keep the timer
     *     running, but commit the most recent value when it fires.
     */
    private _handleInputWithHysteresis(value: number): void {
        if (typeof value !== "number" || !isFinite(value)) {
            // Non-numeric / non-finite input: defer to existing behaviour.
            this._setStateBasedOnInputValue(value);
            return;
        }

        const currentlyActive = !!this.activeState?.getValue();
        const wouldBeActive = this._wouldBeActive(value);

        // Latch-skip: if the alarm is currently active AND latched, refuse
        // to drive the deactivation path at all. We can't even forward the
        // sample to _setStateBasedOnInputValue because the subclass would
        // mutate limitState (e.g. High → null) before super blocks the
        // event — and that lost limitState breaks the post-Reset()
        // re-evaluation (oldState would already be null, so the deactivate
        // event never fires). Re-escalations within the active zone still
        // pass through (they're handled by the same-active-zone branch
        // below).
        if (currentlyActive && !wouldBeActive) {
            const branch = this.currentBranch?.();
            if (branch && branch.getLatchedState() === true) {
                this._clearHysteresisTimer();
                return;
            }
        }

        // Same active-zone (Active→Active or Inactive→Inactive) — apply
        // immediately. Cancels any pending opposite-direction timer too,
        // because that timer is no longer relevant.
        if (currentlyActive === wouldBeActive) {
            this._clearHysteresisTimer();
            this._setStateBasedOnInputValue(value);
            return;
        }

        const delay = wouldBeActive ? this._readDelayProperty("OnDelay") : this._readDelayProperty("OffDelay");
        if (delay <= 0) {
            this._clearHysteresisTimer();
            this._setStateBasedOnInputValue(value);
            return;
        }

        // Same-direction sample during a pending timer — refresh value, keep timer.
        if (this._hysteresisTimer && this._hysteresisPendingActive === wouldBeActive) {
            this._hysteresisPendingValue = value;
            return;
        }

        // Different-direction transition (or first transition): cancel any
        // previous timer and start a fresh one.
        this._clearHysteresisTimer();
        this._hysteresisPendingActive = wouldBeActive;
        this._hysteresisPendingValue = value;
        this._hysteresisTimer = setTimeout(() => {
            this._hysteresisTimer = null;
            const finalValue = this._hysteresisPendingValue;
            this._hysteresisPendingActive = undefined;
            this._hysteresisPendingValue = undefined;
            if (finalValue !== undefined) {
                this._setStateBasedOnInputValue(finalValue);
            }
        }, delay);
    }

    private _clearHysteresisTimer(): void {
        if (this._hysteresisTimer) {
            clearTimeout(this._hysteresisTimer);
            this._hysteresisTimer = null;
            this._hysteresisPendingActive = undefined;
            this._hysteresisPendingValue = undefined;
        }
    }

    /**
     * Compute whether `value` would put the alarm into the active state
     * without committing the change. Mirrors the limit checks in the
     * concrete subclasses but consolidated here because all subclasses
     * share the same four limit properties.
     */
    protected _wouldBeActive(value: number): boolean {
        if (this.highHighLimit && this.getHighHighLimit() < value) return true;
        if (this.highLimit && this.getHighLimit() < value) return true;
        if (this.lowLowLimit && this.getLowLowLimit() > value) return true;
        if (this.lowLimit && this.getLowLimit() > value) return true;
        return false;
    }

    /**
     * Read OnDelay/OffDelay (in ms) from the property; returns 0 when the
     * property is absent or holds a non-positive / non-numeric value. The
     * 0-fallback preserves the original (no-hysteresis) behaviour for
     * alarms instantiated before this patch.
     */
    private _readDelayProperty(name: "OnDelay" | "OffDelay"): number {
        const prop = this.getPropertyByName(name) as UAVariable | undefined;
        if (!prop) return 0;
        const v = prop.readValue?.()?.value?.value;
        return typeof v === "number" && v > 0 ? v : 0;
    }

    protected _watchLimits(): void {
        /// ----------------------------------------------------------------------
        /// Installing Limits monitored
        const _updateState = () => this.updateState();

        if (this.highHighLimit) {
            this.highHighLimit.on("value_changed", _updateState);
        }
        if (this.highLimit) {
            this.highLimit.on("value_changed", _updateState);
        }
        if (this.lowLimit) {
            this.lowLimit.on("value_changed", _updateState);
        }
        if (this.lowLowLimit) {
            this.lowLowLimit.on("value_changed", _updateState);
        }
    }

    protected evaluateConditionsAfterEnabled(): void {
        assert(this.getEnabledState() === true);
        // simulate input value event
        const input = this.getInputNodeNode();
        if (!input) {
            return;
        }
        const dataValue = input.readValue();
        this._onInputDataValueChange(dataValue);
    }
}
