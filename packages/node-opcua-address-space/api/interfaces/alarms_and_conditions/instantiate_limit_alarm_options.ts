// import type { UAVariable } from "node-opcua-address-space-base";
import type { NodeId } from "node-opcua-nodeid";
import type { UAVariable } from "../../index.js";
import type { InstantiateAlarmConditionOptions } from "./instantiate_alarm_condition_options.js";

export interface InstantiateLimitAlarmOptions extends InstantiateAlarmConditionOptions {
    highHighLimit?: number;
    highLimit: number;
    lowLimit: number;
    lowLowLimit?: number;

    inputNode: UAVariable | NodeId;

    /**
     * OnDelay of the alarm, in milliseconds (OPC 10000-9, AlarmConditionType).
     * The input must stay in an alarm range for this time before the alarm becomes active.
     * When given and greater than 0, the alarm gets the optional OnDelay property.
     */
    onDelay?: number;
    /**
     * OffDelay of the alarm, in milliseconds (OPC 10000-9, AlarmConditionType).
     * The input must stay out of all alarm ranges for this time before the alarm becomes inactive.
     * When given and greater than 0, the alarm gets the optional OffDelay property.
     */
    offDelay?: number;
}
