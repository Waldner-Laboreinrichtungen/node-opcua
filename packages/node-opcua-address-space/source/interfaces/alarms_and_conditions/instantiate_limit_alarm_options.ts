import { UAVariable } from "node-opcua-address-space-base";
import { InstantiateAlarmConditionOptions } from "./instantiate_alarm_condition_options";

export interface InstantiateLimitAlarmOptions extends InstantiateAlarmConditionOptions {
    highHighLimit?: number;
    highLimit: number;
    lowLimit: number;
    lowLowLimit?: number;
    inputNode: UAVariable;
    /**
     * Hysteresis delay before transitioning the alarm from inactive to
     * active, in milliseconds. The input must remain in the violating range
     * continuously for this duration before the activation event fires.
     * 0 (default) disables the delay — same behaviour as before this option
     * existed. Per OPC UA Part 9, AlarmConditionType OnDelay property.
     */
    onDelay?: number;
    /**
     * Hysteresis delay before transitioning the alarm from active to
     * inactive, in milliseconds. The input must remain in the safe range
     * continuously for this duration before the deactivation event fires.
     * 0 (default) disables the delay. Per OPC UA Part 9, AlarmConditionType
     * OffDelay property.
     */
    offDelay?: number;
}
