#!/usr/bin/env node
/**
 * Prepares the packages of this repository for a publish to GitHub Packages as
 * @waldner-laboreinrichtungen/<name>@<version>. The publish workflow runs it after the build,
 * on its own checkout; the changes are never committed (ADR-015 of lcc-system).
 *
 *   node .github/lcc/scope-packages.mjs 2.192.0-lcc.1
 *
 * For every package in packages/* and packages_extra/*:
 *   - name        -> @waldner-laboreinrichtungen/<name>
 *   - version     -> the given version
 *   - a dependency on another package of the repository keeps its unscoped key and points at the
 *     scoped package through an npm alias: "node-opcua-address-space":
 *     "npm:@waldner-laboreinrichtungen/node-opcua-address-space@<version>". The installed folder
 *     keeps the unscoped name, so imports and require.resolve calls of the code still resolve.
 *   - repository  -> this fork, so GitHub Packages links the package to it
 *   - publishConfig.registry -> GitHub Packages
 *
 * Prints the directories of the packages to publish (not private), one per line, on stdout.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCOPE = "@waldner-laboreinrichtungen";
const REGISTRY = "https://npm.pkg.github.com";
const REPOSITORY = "https://github.com/Waldner-Laboreinrichtungen/node-opcua.git";

const version = process.argv[2];
if (!version || !/^\d+\.\d+\.\d+-lcc\.\d+$/.test(version)) {
    console.error("usage: scope-packages.mjs <major.minor.patch-lcc.N>");
    process.exit(2);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const packageDirs = ["packages", "packages_extra"].flatMap((parent) =>
    fs
        .readdirSync(path.join(root, parent), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(root, parent, entry.name, "package.json")))
        .map((entry) => path.join(parent, entry.name))
);

const manifests = packageDirs.map((dir) => {
    const file = path.join(root, dir, "package.json");
    return { dir, file, pkg: JSON.parse(fs.readFileSync(file, "utf-8")) };
});

const ownNames = new Set(manifests.map(({ pkg }) => pkg.name));
for (const name of ownNames) {
    if (name.startsWith("@")) {
        console.error(`package ${name} is scoped already: run the script on a clean checkout`);
        process.exit(1);
    }
}

function rewriteDependencies(block) {
    if (!block) {
        return block;
    }
    return Object.fromEntries(
        Object.entries(block).map(([name, range]) => [name, ownNames.has(name) ? `npm:${SCOPE}/${name}@${version}` : range])
    );
}

const toPublish = [];
for (const { dir, file, pkg } of manifests) {
    const unscoped = pkg.name;
    pkg.name = `${SCOPE}/${unscoped}`;
    pkg.version = version;
    pkg.dependencies = rewriteDependencies(pkg.dependencies);
    pkg.peerDependencies = rewriteDependencies(pkg.peerDependencies);
    pkg.optionalDependencies = rewriteDependencies(pkg.optionalDependencies);
    pkg.devDependencies = rewriteDependencies(pkg.devDependencies);
    pkg.repository = { type: "git", url: REPOSITORY, directory: dir };
    pkg.publishConfig = { registry: REGISTRY };
    fs.writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
    if (!pkg.private) {
        toPublish.push({ dir, unscoped });
    }
}

// the umbrella package goes last: when it is on the registry, the release is complete
toPublish.sort((a, b) => (a.unscoped === "node-opcua") - (b.unscoped === "node-opcua"));
for (const { dir } of toPublish) {
    console.log(dir);
}
console.error(`scoped ${manifests.length} packages to ${SCOPE} at ${version}; ${toPublish.length} to publish`);
