/**
 * @module node-opcua-server
 */
// RegisterServerManagerMDNSONLY

import { EventEmitter } from "node:events";
import { assert } from "node-opcua-assert";
import { getFullyQualifiedDomainName } from "node-opcua-hostname";
import { BonjourHolder } from "node-opcua-service-discovery";
import { OPCUABaseServer } from "./base_server.js";
import { type IRegisterServerManager, RegisterServerManagerStatus } from "./i_register_server_manager.js";

/**
 * The host name and the path that announce an endpoint URL on mDNS.
 *
 * The host comes from the URL; when the URL has no host, the fully qualified domain name of
 * this computer is used. The path is "/" when the URL has none.
 */
export function mdnsHostAndPathFromEndpointUrl(endpointUrl: string | null | undefined): { host: string; path: string } {
    let host = "";
    let path = "";
    if (endpointUrl) {
        try {
            const url = new URL(endpointUrl);
            host = url.hostname;
            path = url.pathname;
        } catch {
            // not a URL: use the defaults
        }
    }
    return { host: host || getFullyQualifiedDomainName(), path: path || "/" };
}

/**
 * a RegisterServerManager that declare the server the OPCUA Bonjour service
 * available on the current computer
 */
export class RegisterServerManagerMDNSONLY extends EventEmitter implements IRegisterServerManager {
    public discoveryServerEndpointUrl = "";

    private server?: OPCUABaseServer;
    private bonjour: BonjourHolder;
    private _state: RegisterServerManagerStatus = RegisterServerManagerStatus.NOT_APPLICABLE;

    constructor(options: { server: OPCUABaseServer }) {
        super();
        this.server = options.server;
        assert(this.server);
        assert(this.server instanceof OPCUABaseServer);
        this.bonjour = new BonjourHolder();
        this._state = RegisterServerManagerStatus.INITIALIZING;
    }

    public async stop(): Promise<void> {
        if (this.bonjour) {
            this._state = RegisterServerManagerStatus.UNREGISTERING;
            await this.bonjour.stopAnnouncedOnMulticastSubnet();
            this.emit("serverUnregistered");
            this._state = RegisterServerManagerStatus.INACTIVE;
        }
    }

    public async start(): Promise<void> {
        /* c8 ignore start */
        if (!this.server) {
            throw new Error("internal error");
        }
        /* c8 ignore stop */
        assert(this.server instanceof OPCUABaseServer);

        const capabilities = this.server.capabilitiesForMDNS;
        if (!this.server.serverInfo.applicationUri) {
            throw new Error("internal error: expecting a valid applicationUri");
        }
        const name = this.server.serverInfo.applicationUri;
        const endpoint = this.server.endpoints[0];
        const port = endpoint.port;
        const { host, path } = mdnsHostAndPathFromEndpointUrl(endpoint.endpointDescriptions()[0]?.endpointUrl);

        this._state = RegisterServerManagerStatus.REGISTERING;
        await this.bonjour.announcedOnMulticastSubnet({
            capabilities: capabilities,
            name: name,
            path,
            host,
            port: port
        });
        this._state = RegisterServerManagerStatus.WAITING;
        this.emit("serverRegistered");
    }

    public dispose(): void {
        assert(!this.bonjour.isStarted());
        assert(this.server);
        this.server = undefined;
    }
    public getState(): RegisterServerManagerStatus {
        return this._state;
    }
}
