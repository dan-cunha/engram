#!/usr/bin/env node
// Compatibility stub: a chain driver started before the chain plugin split holds this path in every generation's --settings. Remove with the engram-side chain imports.
import { runChainHook } from "../lib/chain-forward.mjs";

await runChainHook("chain-stop");
