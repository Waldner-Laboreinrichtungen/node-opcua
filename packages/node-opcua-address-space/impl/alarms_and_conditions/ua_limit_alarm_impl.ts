import type { UAEventType, UAProperty, UAVariable } from "node-opcua-address-space-base";
import { assert } from "node-opcua-assert";
import type { UInt16 } from "node-opcua-basic-types";
import { NodeClass } from "node-opcua-data-model";
import { DataValue } from "node-opcua-data-value";
import { make_warningLog } from "node-opcua-debug";
import type { NodeId } from "node-opcua-nodeid";
import { StatusCodes } from "node-opcua-status-code";
import { DataType, type VariantOptions } from "node-opcua-variant";
import type { InstantiateLimitAlarmOptions } from "../../api/interfaces/alarms_and_conditions/instantiate_limit_alarm_options.js";
import type { UALimitAlarmEx } from "../../api/interfaces/alarms_and_conditions/ua_limit_alarm_ex.js";
import type { AddressSpacePrivate } from "../address_space_private.js";
import type { NamespacePrivate } from "../namespace_private.js";
import { UAAlarmConditionImplBase } from "./ua_alarm_condition_impl.js";

const warningLog = make_warningLog("AlarmsAndConditions");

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

/**
 * A pending OnDelay or OffDelay of a limit alarm: the active state the input asks for, and the
 * timer that applies it.
 *
 * Kept outside the instance because a limit alarm is an address space node whose prototype is
 * set after its creation, so class fields are never initialized on it.
 */
interface PendingDelay {
    timer: ReturnType<typeof setTimeout>;
    isActive: boolean;
}
const pendingDelays = new WeakMap<UALimitAlarmImplBase, PendingDelay>();
/** the alarms whose delayed transition is being applied, see `admitActiveStateChange` */
const applyingDelay = new WeakSet<UALimitAlarmImplBase>();

/** @internal */
export class UALimitAlarmImplBase extends UAAlarmConditionImplBase implements UALimitAlarmEx {
    /**
     * The limits, all optional: which ones exist depends on the alarm type instantiated.
     * Installed as child nodes by the address space, not assigned here - hence `declare`.
     */
    declare public readonly highHighLimit?: UAProperty<number, DataType.Double>;
    declare public readonly highLimit?: UAProperty<number, DataType.Double>;
    declare public readonly lowLimit?: UAProperty<number, DataType.Double>;
    declare public readonly lowLowLimit?: UAProperty<number, DataType.Double>;
    declare public readonly baseHighHighLimit?: UAProperty<number, DataType.Double>;
    declare public readonly baseHighLimit?: UAProperty<number, DataType.Double>;
    declare public readonly baseLowLimit?: UAProperty<number, DataType.Double>;
    declare public readonly baseLowLowLimit?: UAProperty<number, DataType.Double>;
    declare public readonly severityHighHigh?: UAProperty<UInt16, DataType.UInt16>;
    declare public readonly severityHigh?: UAProperty<UInt16, DataType.UInt16>;
    declare public readonly severityLow?: UAProperty<UInt16, DataType.UInt16>;
    declare public readonly severityLowLow?: UAProperty<UInt16, DataType.UInt16>;
    declare public readonly highHighDeadband?: UAProperty<number, DataType.Double>;
    declare public readonly highDeadband?: UAProperty<number, DataType.Double>;
    declare public readonly lowDeadband?: UAProperty<number, DataType.Double>;
    declare public readonly lowLowDeadband?: UAProperty<number, DataType.Double>;
    declare public readonly onDelay?: UAProperty<number, DataType.Double>;
    declare public readonly offDelay?: UAProperty<number, DataType.Double>;

    public static instantiate(
        namespace: NamespacePrivate,
        limitAlarmTypeId: UAEventType | NodeId | string,
        options: InstantiateLimitAlarmOptions,
        data?: Record<string, VariantOptions>
    ): UALimitAlarmImpl {
        // must provide a inputNode
        // xx assert(Object.prototype.hasOwnProperty.call(options,"conditionOf")); // must provide a conditionOf
        assert(Object.hasOwn(options, "inputNode"), "UALimitAlarm.instantiate: options must provide the inputNode");

        options.optionals = options.optionals || [];
        let count = 0;
        if (Object.hasOwn(options, "highHighLimit")) {
            options.optionals.push("HighHighLimit");
            options.optionals.push("HighHighState");
            count++;
        }
        if (Object.hasOwn(options, "highLimit")) {
            options.optionals.push("HighLimit");
            options.optionals.push("HighState");
            count++;
        }
        if (Object.hasOwn(options, "lowLimit")) {
            options.optionals.push("LowLimit");
            options.optionals.push("LowState");
            count++;
        }
        if (Object.hasOwn(options, "lowLowLimit")) {
            options.optionals.push("LowLowLimit");
            options.optionals.push("LowLowState");
            count++;
        }
        if (options.onDelay !== undefined && options.onDelay > 0) {
            options.optionals.push("OnDelay");
        }
        if (options.offDelay !== undefined && options.offDelay > 0) {
            options.optionals.push("OffDelay");
        }

        // xx assert(options.optionals,"must provide an optionals");
        const alarmNode = UAAlarmConditionImplBase.instantiate(namespace, limitAlarmTypeId, options, data) as UALimitAlarmImpl;

        assert(alarmNode.conditionOfNode() !== null);

        // from spec 1.03: the four limits are listed as optional but at least one is required
        if (count === 0) {
            throw new Error("at least one limit is required");
        }
        return _initialize_limit_alarm_node(alarmNode, options);
    }

    public getHighHighLimit(): number {
        if (!this.highHighLimit) {
            throw new Error("Alarm do not expose highHighLimit");
        }
        return this.highHighLimit.readValue().value.value;
    }

    public getHighLimit(): number {
        if (!this.highLimit) {
            throw new Error("Alarm do not expose highLimit");
        }
        return this.highLimit.readValue().value.value;
    }

    public getLowLimit(): number {
        if (!this.lowLimit) {
            throw new Error("Alarm do not expose lowLimit");
        }
        return this.lowLimit.readValue().value.value;
    }

    public getLowLowLimit(): number {
        if (!this.lowLowLimit) {
            throw new Error("Alarm do not expose lowLowLimit");
        }
        return this.lowLowLimit.readValue().value.value;
    }

    public setHighHighLimit(value: number): void {
        if (!this.highHighLimit) {
            throw new Error("LimitAlarm instance must expose the optional HighHighLimit property");
        }
        this.highHighLimit.setValueFromSource({ dataType: DataType.Double, value });
    }

    public setHighLimit(value: number): void {
        if (!this.highLimit) {
            throw new Error("LimitAlarm instance must expose the optional HighLimit property");
        }
        this.highLimit.setValueFromSource({ dataType: DataType.Double, value });
    }

    public setLowLimit(value: number): void {
        if (!this.lowLimit) {
            throw new Error("LimitAlarm instance must expose the optional LowLimit property");
        }
        this.lowLimit.setValueFromSource({ dataType: DataType.Double, value });
    }
    public setLowLowLimit(value: number): void {
        if (!this.lowLowLimit) {
            throw new Error("LimitAlarm instance must expose the optional LowLowLimit property");
        }
        this.lowLowLimit.setValueFromSource({ dataType: DataType.Double, value });
    }

    public onInputDataValueChange(dataValue: DataValue): void {
        assert(dataValue instanceof DataValue);

        if (dataValue.statusCode.equals(StatusCodes.BadWaitingForInitialData)) {
            // we are not ready yet to use the input node value
            return;
        }
        if (dataValue.statusCode.isNotGood() && !dataValue.statusCode.equals(StatusCodes.UncertainInitialValue)) {
            // genuinely bad status (not the initial uncertain state) → no specific limit state, alarm inactive
            this._cancelDelay();
            this.signalNewCondition(null, false, "Input node value is not good");
            return;
        }
        if (dataValue.value.dataType === DataType.Null) {
            // input not yet set → no specific limit state, alarm inactive
            this._cancelDelay();
            this.signalNewCondition(null, false, "Input node value is null");
            return;
        }
        const value = dataValue.value.value;
        // deliberately the deprecated name, for the same reason as _calculateConditionInfo:
        // an old subclass that overrode `_setStateBasedOnInputValue` is still reached, and a
        // new assignment of the published name is reached through the delegate below.
        this._setStateBasedOnInputValue(value);
    }

    /**
     * How the alarm turns a numeric input value into limit states. Assign to it to give a
     * limit alarm a rule of its own.
     *
     * The base implementation throws: a bare LimitAlarmType has no limit states to set, so
     * every concrete limit alarm type defines this.
     */
    public setStateBasedOnInputValue(_value: number): void {
        throw new Error("setStateBasedOnInputValue must be overriden");
    }

    /**
     * @deprecated assign {@link setStateBasedOnInputValue} instead; this delegates to it.
     */
    public _setStateBasedOnInputValue(value: number): void {
        this.setStateBasedOnInputValue(value);
    }

    /**
     * Applies OnDelay and OffDelay (OPC 10000-9, AlarmConditionType) to a change of the active state.
     *
     * A concrete limit alarm calls this when its input asks for a new limit state, before it
     * signals the new condition. It returns true when the change may be applied now. It returns
     * false while the input has not stayed in its new range for the OnDelay (inactive to active)
     * or the OffDelay (active to inactive): the alarm then keeps its state, and evaluates the
     * input again when the delay ends.
     *
     * A change that keeps the active state (for example High to HighHigh) is applied at once and
     * cancels a pending delay, because the input went back before the delay ended. Without an
     * OnDelay or OffDelay property, or with a value of 0, every change is applied at once.
     *
     * @internal
     */
    public admitActiveStateChange(isActive: boolean): boolean {
        if (applyingDelay.has(this)) {
            return true;
        }
        const currentlyActive = !!this.activeState.getValue();
        if (isActive === currentlyActive) {
            this._cancelDelay();
            return true;
        }
        const delay = _readDelay(isActive ? this.onDelay : this.offDelay);
        if (delay <= 0) {
            this._cancelDelay();
            return true;
        }
        const pending = pendingDelays.get(this);
        if (pending && pending.isActive === isActive) {
            // the input is still in its new range: wait for the delay that runs
            return false;
        }
        this._cancelDelay();
        const timer = setTimeout(() => {
            pendingDelays.delete(this);
            if (!this.getEnabledState()) {
                return;
            }
            applyingDelay.add(this);
            try {
                this.updateState();
            } finally {
                applyingDelay.delete(this);
            }
        }, delay);
        pendingDelays.set(this, { timer, isActive });
        return false;
    }

    /** @internal */
    public _cancelDelay(): void {
        const pending = pendingDelays.get(this);
        if (pending) {
            clearTimeout(pending.timer);
            pendingDelays.delete(this);
        }
    }

    public dispose(): void {
        this._cancelDelay();
        super.dispose();
    }

    /** @internal */
    public _watchLimits(): void {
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

/** @internal */
export const UALimitAlarmImpl = UALimitAlarmImplBase;
/** @internal */
export type UALimitAlarmImpl = UALimitAlarmImplBase;

/**
 * The part of {@link InstantiateLimitAlarmOptions} that the initialization step below reads.
 *
 * @internal
 */
export type LimitAlarmInitializationOptions = Pick<
    Partial<InstantiateLimitAlarmOptions>,
    "highHighLimit" | "highLimit" | "lowLimit" | "lowLowLimit" | "onDelay" | "offDelay"
> & {
    inputNode: UAVariable | NodeId;
};

/**
 * The limit alarm half of the wiring, everything that follows the alarm initialization.
 *
 * Shared by {@link UALimitAlarmImplBase.instantiate} and by `promoteToLimitAlarm`. A limit given in
 * the options is written to its property; a limit left out keeps whatever value its property holds.
 *
 * @internal
 */
export function _initialize_limit_alarm_node(
    alarmNode: UALimitAlarmImpl,
    options: LimitAlarmInitializationOptions
): UALimitAlarmImpl {
    Object.setPrototypeOf(alarmNode, UALimitAlarmImpl.prototype);

    const addressSpace = alarmNode.addressSpace as AddressSpacePrivate;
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
    if (!alarmNode.highHighLimit && !alarmNode.highLimit && !alarmNode.lowLimit && !alarmNode.lowLowLimit) {
        throw new Error("at least one limit is required");
    }

    const dataType = addressSpace.findCorrespondingBasicDataType(inputNode.dataType);

    if (-1 === uaLimitAlarmInputSupportedDataType.indexOf(dataType)) {
        const message = `UALimitAlarm.instantiate: inputNode must be of type ${uaLimitAlarmInputSupportedDataType
            .map((a) => DataType[a])
            .join("|")}, got ${DataType[dataType]}`;
        warningLog(message);
        throw new Error(message);
    }

    if (Object.hasOwn(options, "highHighLimit") && options.highHighLimit !== undefined) {
        alarmNode.setHighHighLimit(options.highHighLimit);
    }
    if (Object.hasOwn(options, "highLimit")) {
        alarmNode.setHighLimit(options.highLimit as number);
    }
    if (Object.hasOwn(options, "lowLimit")) {
        alarmNode.setLowLimit(options.lowLimit as number);
    }
    if (Object.hasOwn(options, "lowLowLimit") && options.lowLowLimit !== undefined) {
        alarmNode.setLowLowLimit(options.lowLowLimit);
    }
    // OnDelay and OffDelay are read when the active state changes, so a later write takes effect
    if (options.onDelay !== undefined && options.onDelay > 0) {
        alarmNode.onDelay?.setValueFromSource({ dataType: DataType.Double, value: options.onDelay });
    }
    if (options.offDelay !== undefined && options.offDelay > 0) {
        alarmNode.offDelay?.setValueFromSource({ dataType: DataType.Double, value: options.offDelay });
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

/** The value of an OnDelay or OffDelay property in milliseconds; 0 when it is absent or not a positive number. */
function _readDelay(property: UAProperty<number, DataType.Double> | undefined): number {
    const value = property?.readValue().value.value;
    return typeof value === "number" && value > 0 ? value : 0;
}
