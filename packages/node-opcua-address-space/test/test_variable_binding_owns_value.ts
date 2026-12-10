import { DataValue } from "node-opcua-data-value";
import { describeWithLeakDetector as describe } from "node-opcua-leak-detector";
import { nodesets } from "node-opcua-nodesets";
import { type StatusCode, StatusCodes } from "node-opcua-status-code";
import { DataType, Variant } from "node-opcua-variant";
import should from "should";
import { AddressSpace, SessionContext, type UAVariable } from "../dist/api/index.js";
import { generateAddressSpace } from "../nodeJS.js";

const context = SessionContext.defaultContext;

// A binding that owns the value: the getter answers an override when there is one, else the value
// that the variable holds from its source; the setter keeps a written value as the override, and a
// Null value removes the override. The variable must keep the source value untouched.
describe("bindVariable with ownsValue: the getter and the setter own the value", () => {
    let addressSpace: AddressSpace;

    before(async () => {
        addressSpace = AddressSpace.create();
        addressSpace.registerNamespace("http://sterfive.com/UA/OwnsValue/");
        await generateAddressSpace(addressSpace, [nodesets.standard]);
    });
    after(() => {
        addressSpace.dispose();
    });

    /** the Value the Variable holds: here, the value from the source */
    const stored = (variable: UAVariable) => (variable as unknown as { $dataValue: DataValue }).$dataValue;
    const double = (value: number) => new Variant({ dataType: DataType.Double, value });

    function makeOverriddenVariable(browseName: string, options: { asyncGetter?: boolean } = {}) {
        const namespace = addressSpace.getOwnNamespace();
        const variable = namespace.addVariable({
            browseName,
            dataType: DataType.Double,
            organizedBy: addressSpace.rootFolder.objects,
            minimumSamplingInterval: 0
        });
        variable.setValueFromSource(double(5));
        const binding = { override: null as DataValue | null, writes: [] as DataValue[] };
        const get = () => binding.override ?? stored(variable);
        variable.bindVariable({
            timestamped_get: options.asyncGetter ? async () => get() : get,
            timestamped_set: async (dataValue: DataValue): Promise<StatusCode> => {
                binding.writes.push(dataValue);
                if (dataValue.value.dataType === DataType.Null) {
                    binding.override = null;
                    return StatusCodes.Good;
                }
                binding.override = new DataValue({ value: dataValue.value, statusCode: StatusCodes.GoodLocalOverride });
                return StatusCodes.GoodLocalOverride;
            },
            ownsValue: true
        });
        return { variable, binding };
    }

    it("OV-1 a read answers the getter and keeps the value from the source", () => {
        const { variable, binding } = makeOverriddenVariable("OV1");
        binding.override = new DataValue({ value: double(42), statusCode: StatusCodes.GoodLocalOverride });
        const dataValue = variable.readValue(context);
        should(dataValue.value.value).eql(42);
        should(dataValue.statusCode).eql(StatusCodes.GoodLocalOverride);
        should(stored(variable).value.value).eql(5);
    });

    it("OV-2 a write reaches the setter and does not change the value from the source", async () => {
        const { variable, binding } = makeOverriddenVariable("OV2");
        const changes: number[] = [];
        variable.on("value_changed", (dataValue: DataValue) => changes.push(dataValue.value.value));

        const statusCode = await variable.writeValue(context, new DataValue({ value: double(42) }));
        should(statusCode).eql(StatusCodes.GoodLocalOverride);
        should(binding.writes.length).eql(1);
        should(stored(variable).value.value).eql(5);
        should(changes).eql([]);
        should(variable.readValue(context).value.value).eql(42);
    });

    it("OV-3 a write of a Null value reaches the setter, which removes the override", async () => {
        const { variable, binding } = makeOverriddenVariable("OV3");
        await variable.writeValue(context, new DataValue({ value: double(42) }));

        const statusCode = await variable.writeValue(context, new DataValue({ value: new Variant({ dataType: DataType.Null }) }));
        should(statusCode).eql(StatusCodes.Good);
        should(binding.writes.length).eql(2);
        should(binding.override).eql(null);
        should(variable.readValue(context).value.value).eql(5);
    });

    it("OV-4 a new value from the source shows when there is no override", async () => {
        const { variable } = makeOverriddenVariable("OV4");
        variable.setValueFromSource(double(7));
        should(variable.readValue(context).value.value).eql(7);
    });

    it("OV-5 an asynchronous getter: a refresh answers the getter and keeps the value from the source", async () => {
        const { variable, binding } = makeOverriddenVariable("OV5", { asyncGetter: true });
        binding.override = new DataValue({ value: double(42), statusCode: StatusCodes.GoodLocalOverride });
        const dataValue = await variable.readValueAsync(context);
        should(dataValue.value.value).eql(42);
        should(stored(variable).value.value).eql(5);
    });

    it("OV-6 ownsValue needs a setter", () => {
        const namespace = addressSpace.getOwnNamespace();
        const variable = namespace.addVariable({
            browseName: "OV6",
            dataType: DataType.Double,
            organizedBy: addressSpace.rootFolder.objects
        });
        should(() => variable.bindVariable({ timestamped_get: () => new DataValue({ value: double(1) }), ownsValue: true })).throw(
            /ownsValue needs a timestamped_set/
        );
    });

    it("OV-7 without ownsValue a Null write is refused and a written value is stored, as before", async () => {
        const namespace = addressSpace.getOwnNamespace();
        let value = new DataValue({ value: double(1) });
        const variable = namespace.addVariable({
            browseName: "OV7",
            dataType: DataType.Double,
            organizedBy: addressSpace.rootFolder.objects,
            value: {
                timestamped_get: () => value,
                timestamped_set: async (dataValue: DataValue) => {
                    value = dataValue;
                    return StatusCodes.Good;
                }
            }
        } as never) as UAVariable;

        const nullStatus = await variable.writeValue(context, new DataValue({ value: new Variant({ dataType: DataType.Null }) }));
        should(nullStatus).eql(StatusCodes.BadTypeMismatch);

        const statusCode = await variable.writeValue(context, new DataValue({ value: double(42) }));
        should(statusCode).eql(StatusCodes.Good);
        should(stored(variable).value.value).eql(42);
    });

    it("OV-8 a variable with a value and the default setter stores a written value", async () => {
        const namespace = addressSpace.getOwnNamespace();
        const variable = namespace.addVariable({
            browseName: "OV8",
            dataType: DataType.Double,
            organizedBy: addressSpace.rootFolder.objects,
            value: { dataType: DataType.Double, value: 1 }
        });
        const statusCode = await variable.writeValue(context, new DataValue({ value: double(42) }));
        should(statusCode).eql(StatusCodes.Good);
        should(stored(variable).value.value).eql(42);
    });
});
