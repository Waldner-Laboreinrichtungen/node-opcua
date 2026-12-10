import { getFullyQualifiedDomainName, prepareFQDN } from "node-opcua-hostname";
import should from "should";
import { mdnsHostAndPathFromEndpointUrl } from "../source/register_server_manager_mdns_only.js";

describe("RegisterServerManagerMDNSONLY - host and path of the mDNS announcement", () => {
    // the server computes the fully qualified domain name when it starts, before the announcement
    before(async () => {
        await prepareFQDN();
    });
    it("takes the host name and the path from the endpoint URL", () => {
        should(mdnsHostAndPathFromEndpointUrl("opc.tcp://lcc-onprem.local:4840/UA/Server")).eql({
            host: "lcc-onprem.local",
            path: "/UA/Server"
        });
    });
    it("uses '/' when the endpoint URL has no path", () => {
        should(mdnsHostAndPathFromEndpointUrl("opc.tcp://myhost:4840")).eql({ host: "myhost", path: "/" });
    });
    it("takes an IP address as the host", () => {
        should(mdnsHostAndPathFromEndpointUrl("opc.tcp://192.168.1.20:4840/")).eql({ host: "192.168.1.20", path: "/" });
    });
    it("uses the fully qualified domain name when there is no endpoint URL", () => {
        should(mdnsHostAndPathFromEndpointUrl(undefined)).eql({ host: getFullyQualifiedDomainName(), path: "/" });
    });
    it("uses the fully qualified domain name when the endpoint URL cannot be parsed", () => {
        should(mdnsHostAndPathFromEndpointUrl("not a url")).eql({ host: getFullyQualifiedDomainName(), path: "/" });
    });
});
